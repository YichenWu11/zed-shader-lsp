import path from "node:path";
import {
  BUILTIN_HOVER_MAP,
  BUILTIN_NAMES,
  BUILTIN_SIGNATURES,
  CompletionItemKind,
  DocumentHighlightKind,
  ENGINE_MACROS,
  HLSL_INTRINSICS,
  HLSL_KEYWORDS,
  HLSL_SEMANTICS,
  HLSL_TYPES,
  InsertTextFormat,
  PRAGMA_DIRECTIVES,
  RESOURCE_METHODS,
  SHADERLAB_KEYWORDS,
  SHADERLAB_STATE_VALUES,
  SymbolKind,
} from "./builtins.mjs";
import { pathToUri } from "./includes.mjs";
import { stripTypeTemplate } from "./indexer.mjs";
import { isInsideCodeBlock } from "./shaderlab.mjs";

const VECTOR_TYPE_RE = /^(?:float|half|real|min16float|MaterialFloat|double|int|uint|bool)([234])$/;

function isIdentChar(ch) {
  return !!ch && /[A-Za-z0-9_]/.test(ch);
}

export function getWordAtPosition(lineText, character) {
  if (!lineText) return null;
  let idx = Math.max(0, Math.min(character, lineText.length));
  if (idx > 0 && !isIdentChar(lineText[idx]) && isIdentChar(lineText[idx - 1])) {
    idx--;
  }
  if (!isIdentChar(lineText[idx])) return null;
  let start = idx;
  while (start > 0 && isIdentChar(lineText[start - 1])) start--;
  let end = idx + 1;
  while (end < lineText.length && isIdentChar(lineText[end])) end++;
  return {
    word: lineText.slice(start, end),
    start,
    end,
  };
}

function makeRange(startLine, startChar, endLine, endChar) {
  const sLine = Math.max(0, startLine);
  const sChar = Math.max(0, startChar);
  let eLine = Math.max(sLine, endLine);
  let eChar = Math.max(0, endChar);
  if (eLine === sLine && eChar < sChar) {
    eChar = sChar;
  }
  return {
    start: { line: sLine, character: sChar },
    end: { line: eLine, character: eChar },
  };
}

function getLineEndChar(doc, line) {
  return (doc.lines[line] ?? "").length;
}

function getIncludeAtPosition(doc, line, character) {
  const inc = doc.includes.find((item) => item.line === line);
  if (!inc) return null;
  if (character >= inc.startChar && character <= inc.endChar) {
    return inc;
  }
  return null;
}

function getPragmaEntryAtPosition(doc, line, character) {
  const pr = doc.pragmas.find(
    (item) =>
      item.line === line &&
      item.entryName &&
      character >= item.entryStartChar &&
      character <= item.entryEndChar
  );
  return pr || null;
}

function isVariableInScope(variable, line) {
  if (variable.scopeStartLine === -1 || variable.scopeStartLine === undefined) {
    return true;
  }
  const end = variable.scopeEndLine >= 0 ? variable.scopeEndLine : Number.MAX_SAFE_INTEGER;
  return line >= variable.scopeStartLine && line <= end;
}

function getScopedVariables(doc, line, includedDocs = []) {
  const locals = [];
  const globals = [];
  for (const v of doc.variables || []) {
    if (!isVariableInScope(v, line)) continue;
    if (v.scopeStartLine >= 0) locals.push(v);
    else globals.push(v);
  }
  const includedGlobals = [];
  for (const incDoc of includedDocs) {
    for (const v of incDoc.variables || []) {
      if (v.scopeStartLine === -1 || v.scopeStartLine === undefined) {
        includedGlobals.push(v);
      }
    }
  }
  return { locals, globals, includedGlobals };
}

function resolveTypeAlias(typeName, doc, includedDocs, workspaceIndex = null, openDocsByPath = new Map()) {
  let current = stripTypeTemplate(typeName);
  if (!current) return "";
  const visited = new Set([current]);

  for (let hop = 0; hop < 4; hop++) {
    let next = "";
    const sources = [doc, ...includedDocs];
    for (const src of sources) {
      const td = (src.typedefs || []).find((t) => t.name === current);
      if (td) {
        next = td.baseTargetType || stripTypeTemplate(td.targetType);
        break;
      }
      const mac = (src.macros || []).find(
        (m) => !m.params && m.name === current && /^[A-Za-z_]\w*$/.test(m.body || "")
      );
      if (mac) {
        next = mac.body;
        break;
      }
    }
    if (!next && workspaceIndex) {
      const wsMatches = workspaceIndex.findDefinitionsByName(current, openDocsByPath, 3);
      const tdHit = wsMatches.find((m) => m.kind === "typedef");
      if (tdHit) {
        next = tdHit.sym.baseTargetType || stripTypeTemplate(tdHit.sym.targetType);
      } else {
        const macHit = wsMatches.find(
          (m) => m.kind === "macro" && !m.sym.params && /^[A-Za-z_]\w*$/.test(m.sym.body || "")
        );
        if (macHit) next = macHit.sym.body;
      }
    }
    if (!next || visited.has(next)) break;
    visited.add(next);
    current = next;
  }
  return current;
}

function findStructByName(typeName, doc, includedDocs, workspaceIndex = null, openDocsByPath = new Map()) {
  const clean = resolveTypeAlias(typeName, doc, includedDocs, workspaceIndex, openDocsByPath);
  if (!clean) return null;
  for (const src of [doc, ...includedDocs]) {
    for (const st of src.structs || []) {
      if (st.name === clean) return { struct: st, src };
    }
  }
  if (workspaceIndex) {
    const wsMatches = workspaceIndex.findDefinitionsByName(clean, openDocsByPath, 5);
    const stHit = wsMatches.find((m) => m.kind === "struct");
    if (stHit) return { struct: stHit.sym, src: stHit.src };
  }
  return null;
}

function findFunctionReturnType(fnName, doc, includedDocs, workspaceIndex = null, openDocsByPath = new Map()) {
  for (const src of [doc, ...includedDocs]) {
    const fn = (src.functions || []).find((f) => f.name === fnName);
    if (fn && fn.returnType) return fn.returnType;
  }
  if (workspaceIndex) {
    const wsMatches = workspaceIndex.findDefinitionsByName(fnName, openDocsByPath, 5);
    const fnHit = wsMatches.find((m) => m.kind === "function");
    if (fnHit && fnHit.sym.returnType) return fnHit.sym.returnType;
  }
  return null;
}

/**
 * Parses a dotted expression ending just before `.`, supporting:
 * - simple identifiers: `input`, `a.b`
 * - subscripts: `_Particles[id.x]`, `lights[0]`
 * - function calls: `GetVertexPositionInputs(IN.positionOS)`
 */
function parseMemberChain(exprBeforeDot) {
  let i = exprBeforeDot.length - 1;
  while (i >= 0 && /\s/.test(exprBeforeDot[i])) i--;
  if (i < 0) return null;

  const segments = [];

  while (i >= 0) {
    let isSubscript = false;
    let isCall = false;

    // Optional trailing `[...]` (may appear multiple times like `a[i][j]` or after call `GetArr()[0]`)
    while (i >= 0 && exprBeforeDot[i] === "]") {
      let depth = 1;
      i--;
      while (i >= 0 && depth > 0) {
        if (exprBeforeDot[i] === "]") depth++;
        else if (exprBeforeDot[i] === "[") depth--;
        i--;
      }
      if (depth !== 0) return null;
      isSubscript = true;
      while (i >= 0 && /\s/.test(exprBeforeDot[i])) i--;
    }

    // Optional `(...)` call arguments
    if (i >= 0 && exprBeforeDot[i] === ")") {
      let depth = 1;
      i--;
      while (i >= 0 && depth > 0) {
        if (exprBeforeDot[i] === ")") depth++;
        else if (exprBeforeDot[i] === "(") depth--;
        i--;
      }
      if (depth !== 0) return null;
      isCall = true;
      while (i >= 0 && /\s/.test(exprBeforeDot[i])) i--;
    }

    // Read identifier
    const end = i + 1;
    while (i >= 0 && isIdentChar(exprBeforeDot[i])) i--;
    const start = i + 1;
    const name = exprBeforeDot.slice(start, end);
    if (!name || !/^[A-Za-z_]\w*$/.test(name)) break;

    segments.unshift({ name, isCall, isSubscript });

    while (i >= 0 && /\s/.test(exprBeforeDot[i])) i--;
    if (i >= 0 && exprBeforeDot[i] === ".") {
      i--;
      while (i >= 0 && /\s/.test(exprBeforeDot[i])) i--;
      continue;
    }
    break;
  }

  return segments.length > 0 ? segments : null;
}

/**
 * Resolves a dotted expression chain like `input.uv`, `_Particles[i]`, or
 * `GetMainLight(coord)` at `line`, returning the type before the final `.`.
 */
function resolveMemberChainType(
  chainSegments,
  doc,
  line,
  includedDocs,
  workspaceIndex = null,
  openDocsByPath = new Map()
) {
  if (!chainSegments || chainSegments.length === 0) return null;
  const normalized = chainSegments.map((s) =>
    typeof s === "string" ? { name: s, isCall: false, isSubscript: false } : s
  );

  const root = normalized[0];
  let currentType = null;

  if (root.isCall) {
    const ret = findFunctionReturnType(
      root.name,
      doc,
      includedDocs,
      workspaceIndex,
      openDocsByPath
    );
    if (ret) {
      currentType = stripTypeTemplate(ret);
    }
  } else {
    const { locals, globals, includedGlobals } = getScopedVariables(doc, line, includedDocs);
    const allVars = [...locals, ...globals, ...includedGlobals];

    let rootVar = null;
    for (const v of allVars) {
      if (v.name === root.name) {
        if (!rootVar || (v.scopeStartLine >= 0 && v.line <= line)) {
          rootVar = v;
        }
      }
    }
    if (rootVar) {
      if (root.isSubscript && rootVar.elementType) {
        currentType = rootVar.elementType;
      } else if (rootVar.baseType === "ConstantBuffer" && rootVar.elementType) {
        currentType = rootVar.elementType;
      } else {
        currentType = rootVar.baseType || stripTypeTemplate(rootVar.type);
      }
    }
  }

  if (!currentType) return null;
  currentType = resolveTypeAlias(currentType, doc, includedDocs, workspaceIndex, openDocsByPath);

  for (let i = 1; i < normalized.length; i++) {
    const seg = normalized[i];
    const structHit = findStructByName(
      currentType,
      doc,
      includedDocs,
      workspaceIndex,
      openDocsByPath
    );
    if (!structHit) return null;
    const field = (structHit.struct.fields || []).find((f) => f.name === seg.name);
    if (!field) return null;
    currentType =
      seg.isSubscript && field.elementType
        ? field.elementType
        : field.baseType || stripTypeTemplate(field.type);
    currentType = resolveTypeAlias(currentType, doc, includedDocs, workspaceIndex, openDocsByPath);
  }
  return currentType;
}

function getMemberAccessContext(lineText, character) {
  const before = lineText.slice(0, character);
  const dotMatch = before.match(/\.\s*([A-Za-z_0-9]*)$/);
  if (!dotMatch) return null;
  const beforeDot = before.slice(0, dotMatch.index);
  const segments = parseMemberChain(beforeDot);
  if (!segments) return null;
  return {
    segments,
    memberPrefix: dotMatch[1] || "",
  };
}

function getVectorSwizzles(dim) {
  const compXYZW = ["x", "y", "z", "w"].slice(0, dim);
  const compRGBA = ["r", "g", "b", "a"].slice(0, dim);
  const items = [];
  for (const c of compXYZW) items.push([c, "Vector component"]);
  for (const c of compRGBA) items.push([c, "Color channel component"]);
  if (dim >= 2) {
    items.push(["xy", "2-component swizzle"], ["rg", "2-component color swizzle"]);
  }
  if (dim >= 3) {
    items.push(["xyz", "3-component swizzle"], ["rgb", "3-component color swizzle"]);
  }
  if (dim === 4) {
    items.push(["xyzw", "4-component swizzle"], ["rgba", "4-component color swizzle"]);
  }
  return items;
}

export function getCompletions(
  doc,
  position,
  includeResolver,
  symbolStore,
  openDocsByPath,
  workspaceIndex = null
) {
  const lineText = doc.lines[position.line] ?? "";
  const before = lineText.slice(0, position.character);

  // 1. Inside #include "..." or #include_with_pragmas "..."
  const incMatch = before.match(/^\s*#\s*(?:include|include_with_pragmas)\s*[<"]([^>"]*)$/);
  if (incMatch) {
    const entries = includeResolver.suggestIncludeEntries(incMatch[1], doc.filePath);
    return entries.map((entry, idx) => ({
      label: entry.label,
      kind: entry.isDir ? CompletionItemKind.Folder : CompletionItemKind.File,
      insertText: entry.label,
      sortText: `${entry.isDir ? "0" : "1"}_${String(idx).padStart(4, "0")}`,
    }));
  }

  // 1b. Inside #ifdef / #ifndef / defined(...)
  const ppCondMatch =
    before.match(/^\s*#\s*(?:ifdef|ifndef)\s+([A-Za-z_0-9]*)$/) ||
    before.match(/\bdefined\s*\(\s*([A-Za-z_0-9]*)$/);
  if (ppCondMatch) {
    const prefix = ppCondMatch[1].toLowerCase();
    const includedDocs = symbolStore.collectIncludedSymbols(doc, openDocsByPath);
    const seen = new Set();
    const items = [];
    for (const src of [doc, ...includedDocs]) {
      const isLocal = src.uri === doc.uri;
      const tag = isLocal ? "local" : path.basename(src.filePath);
      for (const mac of src.macros || []) {
        if (seen.has(mac.name)) continue;
        if (prefix && !mac.name.toLowerCase().startsWith(prefix)) continue;
        seen.add(mac.name);
        items.push({
          label: mac.name,
          kind: CompletionItemKind.Constant,
          detail: mac.isShaderKeyword
            ? `${mac.signature} (variant keyword)`
            : `${mac.signature} (${tag})`,
          sortText: `${isLocal ? "0" : "1"}_${mac.name}`,
        });
      }
    }
    return items.slice(0, 100);
  }

  // 2. After #pragma vertex|fragment|kernel <funcName>
  const pragmaEntryMatch = before.match(
    /^\s*#\s*pragma\s+(?:vertex|fragment|geometry|hull|domain|kernel)\s+([A-Za-z_0-9]*)$/
  );
  if (pragmaEntryMatch) {
    const prefix = pragmaEntryMatch[1].toLowerCase();
    return (doc.functions || [])
      .filter((fn) => fn.name.toLowerCase().startsWith(prefix))
      .map((fn) => ({
        label: fn.name,
        kind: CompletionItemKind.Function,
        detail: fn.signature,
        sortText: `0_${fn.name}`,
      }));
  }

  // 3. After #pragma <directive>
  const pragmaMatch = before.match(/^\s*#\s*pragma\s+([A-Za-z_0-9]*)$/);
  if (pragmaMatch) {
    const prefix = pragmaMatch[1].toLowerCase();
    return PRAGMA_DIRECTIVES.filter(([name]) =>
      name.toLowerCase().startsWith(prefix)
    ).map(([name, detail, docText]) => ({
      label: name,
      kind: CompletionItemKind.Keyword,
      detail,
      documentation: docText,
    }));
  }

  const inCode = isInsideCodeBlock(doc.shaderLab, position.line);

  // 4. ShaderLab outside HLSLPROGRAM/CGPROGRAM
  if (doc.shaderLab && !inCode) {
    // 4a. Render state values (e.g. `Cull Ba...`, `ZWrite O...`, `Blend Src...`)
    const stateMatch = before.match(
      /^\s*(Cull|ZWrite|ZTest|Blend|BlendOp|ColorMask|AlphaToMask)\s+([A-Za-z0-9_ ]*)$/
    );
    if (stateMatch) {
      const stateKey = stateMatch[1];
      const valPrefix = stateMatch[2].trim().toLowerCase();
      const candidates = SHADERLAB_STATE_VALUES[stateKey] || [];
      return candidates
        .filter(([val]) => val.toLowerCase().startsWith(valPrefix))
        .map(([val, desc], idx) => ({
          label: val,
          kind: CompletionItemKind.Constant,
          detail: `ShaderLab ${stateKey}`,
          documentation: desc,
          sortText: `0_${String(idx).padStart(2, "0")}`,
        }));
    }

    const wordMatch = before.match(/([A-Za-z_]\w*)$/);
    const prefix = wordMatch ? wordMatch[1].toLowerCase() : "";
    const items = [];
    for (const [kw, desc] of SHADERLAB_KEYWORDS) {
      if (prefix && !kw.toLowerCase().startsWith(prefix)) continue;
      items.push({
        label: kw,
        kind: CompletionItemKind.Keyword,
        detail: "ShaderLab",
        documentation: desc,
        sortText: `1_${kw}`,
      });
    }
    if (!prefix || "hlslprogram".startsWith(prefix)) {
      items.push({
        label: "HLSLPROGRAM ... ENDHLSL",
        kind: CompletionItemKind.Snippet,
        detail: "ShaderLab HLSL block snippet",
        insertText: "HLSLPROGRAM\n#pragma vertex ${1:vert}\n#pragma fragment ${2:frag}\n\n$0\nENDHLSL",
        insertTextFormat: InsertTextFormat.Snippet,
        sortText: "0_HLSLPROGRAM",
      });
    }
    return items.slice(0, 100);
  }

  const includedDocs = symbolStore.collectIncludedSymbols(doc, openDocsByPath);

  // 5. Member access completion: `var.`, `_Buf[i].`, or `GetMainLight().`
  const memberCtx = getMemberAccessContext(lineText, position.character);
  if (memberCtx) {
    const ownerType = resolveMemberChainType(
      memberCtx.segments,
      doc,
      position.line,
      includedDocs,
      workspaceIndex,
      openDocsByPath
    );
    if (!ownerType) return [];
    const prefix = memberCtx.memberPrefix.toLowerCase();
    const memberItems = [];

    // 5a. Struct fields
    const structHit = findStructByName(
      ownerType,
      doc,
      includedDocs,
      workspaceIndex,
      openDocsByPath
    );
    if (structHit) {
      for (const field of structHit.struct.fields || []) {
        if (prefix && !field.name.toLowerCase().startsWith(prefix)) continue;
        memberItems.push({
          label: field.name,
          kind: CompletionItemKind.Field,
          detail: field.signature,
          documentation: field.semantic ? `Semantic: \`${field.semantic}\`` : undefined,
          sortText: `0_${field.name}`,
        });
      }
      return memberItems;
    }

    // 5b. HLSL resource methods (Texture2D.Sample, StructuredBuffer.GetDimensions, etc.)
    const methods = RESOURCE_METHODS[ownerType];
    if (methods) {
      for (const [name, sig, desc] of methods) {
        if (prefix && !name.toLowerCase().startsWith(prefix)) continue;
        memberItems.push({
          label: name,
          kind: CompletionItemKind.Method,
          detail: sig,
          documentation: desc,
          sortText: `0_${name}`,
        });
      }
      return memberItems;
    }

    // 5c. Vector swizzles
    const vecMatch = ownerType.match(VECTOR_TYPE_RE);
    if (vecMatch) {
      const dim = Number(vecMatch[1]);
      for (const [swz, desc] of getVectorSwizzles(dim)) {
        if (prefix && !swz.startsWith(prefix)) continue;
        memberItems.push({
          label: swz,
          kind: CompletionItemKind.Field,
          detail: `${ownerType}.${swz}`,
          documentation: desc,
          sortText: `0_${swz.length}_${swz}`,
        });
      }
      return memberItems;
    }
    return [];
  }

  // 6. Standard HLSL identifier completion (ranked with sortText)
  const wordMatch = before.match(/([A-Za-z_]\w*)$/);
  const prefix = wordMatch ? wordMatch[1].toLowerCase() : "";

  const items = [];
  const seen = new Set();
  const push = (item) => {
    const key = `${item.kind}:${item.label}`;
    if (seen.has(key)) return;
    if (prefix && !item.label.toLowerCase().startsWith(prefix)) return;
    seen.add(key);
    items.push(item);
  };

  // 6a. Local variables & function parameters (highest priority)
  const { locals, globals } = getScopedVariables(doc, position.line, []);
  for (const v of locals) {
    push({
      label: v.name,
      kind: CompletionItemKind.Variable,
      detail: `${v.signature} (${v.isParam ? "param" : "local"})`,
      sortText: `0_${v.name}`,
    });
  }
  for (const v of globals) {
    push({
      label: v.name,
      kind: CompletionItemKind.Variable,
      detail: `${v.signature} (local)`,
      sortText: `1_${v.name}`,
    });
  }

  // 6b. Project symbols (current file first, then recursively resolved #includes)
  for (const source of [doc, ...includedDocs]) {
    const isLocal = source.uri === doc.uri;
    const tag = isLocal ? "local" : path.basename(source.filePath);
    const rank = isLocal ? "1" : "2";
    for (const fn of source.functions || []) {
      push({
        label: fn.name,
        kind: CompletionItemKind.Function,
        detail: `${fn.signature} (${tag})`,
        sortText: `${rank}_${fn.name}`,
      });
    }
    for (const st of source.structs || []) {
      push({
        label: st.name,
        kind: CompletionItemKind.Struct,
        detail: `${st.signature} (${tag})`,
        sortText: `${rank}_${st.name}`,
      });
    }
    for (const td of source.typedefs || []) {
      push({
        label: td.name,
        kind: CompletionItemKind.TypeParameter,
        detail: `${td.signature} (${tag})`,
        sortText: `${rank}_${td.name}`,
      });
    }
    for (const cb of source.cbuffers || []) {
      push({
        label: cb.name,
        kind: CompletionItemKind.Module,
        detail: `${cb.signature} (${tag})`,
        sortText: `${rank}_${cb.name}`,
      });
    }
    for (const mac of source.macros || []) {
      push({
        label: mac.name,
        kind: CompletionItemKind.Constant,
        detail: `${mac.signature} (${tag})`,
        sortText: `${rank}_${mac.name}`,
      });
    }
    for (const prop of source.properties || []) {
      push({
        label: prop.name,
        kind: CompletionItemKind.Property,
        detail: `ShaderLab Property (${prop.propType})`,
        documentation: `${prop.displayName} = ${prop.defaultValue}`,
        sortText: `1_${prop.name}`,
      });
    }
    if (!isLocal) {
      for (const v of source.variables || []) {
        if (v.scopeStartLine === -1 || v.scopeStartLine === undefined) {
          push({
            label: v.name,
            kind: CompletionItemKind.Variable,
            detail: `${v.signature} (${tag})`,
            sortText: `2_${v.name}`,
          });
        }
      }
    }
  }

  // 6c. Engine macros & HLSL builtins
  for (const [name, sig, desc] of ENGINE_MACROS) {
    push({
      label: name,
      kind: CompletionItemKind.Constant,
      detail: sig,
      documentation: desc,
      sortText: `3_${name}`,
    });
  }
  for (const [name, sig, desc] of HLSL_INTRINSICS) {
    push({
      label: name,
      kind: CompletionItemKind.Function,
      detail: sig,
      documentation: desc,
      sortText: `4_${name}`,
    });
  }
  for (const [name, desc] of HLSL_TYPES) {
    push({
      label: name,
      kind: CompletionItemKind.TypeParameter,
      detail: "HLSL type",
      documentation: desc,
      sortText: `4_${name}`,
    });
  }
  for (const [name, desc] of HLSL_SEMANTICS) {
    push({
      label: name,
      kind: CompletionItemKind.Constant,
      detail: "HLSL semantic",
      documentation: desc,
      sortText: `5_${name}`,
    });
  }
  for (const kw of HLSL_KEYWORDS) {
    push({
      label: kw,
      kind: CompletionItemKind.Keyword,
      detail: "HLSL keyword",
      sortText: `6_${kw}`,
    });
  }

  // Useful HLSL block snippets
  if (!prefix || "cbuffer_start".startsWith(prefix)) {
    push({
      label: "CBUFFER_START ... CBUFFER_END",
      kind: CompletionItemKind.Snippet,
      detail: "Unity SRP Batcher constant buffer snippet",
      insertText: "CBUFFER_START(${1:UnityPerMaterial})\n    $0\nCBUFFER_END",
      insertTextFormat: InsertTextFormat.Snippet,
      sortText: "6_CBUFFER_START",
    });
  }

  return items.slice(0, 150);
}

function findSymbolMatches(name, doc, line, symbolStore, openDocsByPath) {
  const includedDocs = symbolStore.collectIncludedSymbols(doc, openDocsByPath);
  const sources = [doc, ...includedDocs];
  const matches = [];

  // 1. Local variables / parameters in current function scope first
  for (const v of doc.variables || []) {
    if (v.name === name && v.scopeStartLine >= 0 && isVariableInScope(v, line)) {
      matches.push({ sym: v, src: doc, kind: "variable" });
    }
  }

  // 2. Top-level symbols across current file and included files
  for (const src of sources) {
    for (const [kind, list] of [
      ["function", src.functions || []],
      ["struct", src.structs || []],
      ["typedef", src.typedefs || []],
      ["cbuffer", src.cbuffers || []],
      ["macro", src.macros || []],
      ["property", src.properties || []],
      ["variable", (src.variables || []).filter((v) => v.scopeStartLine === -1 || v.scopeStartLine === undefined)],
    ]) {
      for (const sym of list) {
        if (sym.name === name) {
          matches.push({ sym, src, kind });
        }
      }
    }
  }
  return matches;
}

function resolveMemberAtPosition(
  doc,
  line,
  wordInfo,
  includedDocs,
  workspaceIndex = null,
  openDocsByPath = new Map()
) {
  const lineText = doc.lines[line] ?? "";
  const beforeWord = lineText.slice(0, wordInfo.start);
  const dotMatch = beforeWord.match(/\.\s*$/);
  if (!dotMatch) return null;

  const beforeDot = beforeWord.slice(0, dotMatch.index);
  const segments = parseMemberChain(beforeDot);
  if (!segments) return null;

  const ownerType = resolveMemberChainType(
    segments,
    doc,
    line,
    includedDocs,
    workspaceIndex,
    openDocsByPath
  );
  if (!ownerType) return null;

  const structHit = findStructByName(
    ownerType,
    doc,
    includedDocs,
    workspaceIndex,
    openDocsByPath
  );
  if (structHit) {
    const field = (structHit.struct.fields || []).find((f) => f.name === wordInfo.word);
    if (field) {
      return { kind: "field", field, struct: structHit.struct, src: structHit.src };
    }
  }

  const methods = RESOURCE_METHODS[ownerType];
  if (methods) {
    const method = methods.find(([mName]) => mName === wordInfo.word);
    if (method) {
      return { kind: "resourceMethod", ownerType, method };
    }
  }

  return null;
}

export function getDefinition(
  doc,
  position,
  includeResolver,
  symbolStore,
  openDocsByPath,
  workspaceIndex = null
) {
  // 1. Go to definition on #include path
  const inc = getIncludeAtPosition(doc, position.line, position.character);
  if (inc) {
    const resolved = includeResolver.resolve(inc.target, doc.filePath);
    if (!resolved) return null;
    return {
      uri: pathToUri(resolved),
      range: makeRange(0, 0, 0, 0),
    };
  }

  // 2. Go to definition on #pragma vertex/fragment/kernel entry point name
  const pragmaEntry = getPragmaEntryAtPosition(doc, position.line, position.character);
  if (pragmaEntry) {
    const includedDocs = symbolStore.collectIncludedSymbols(doc, openDocsByPath);
    const fnMatches = [];
    for (const src of [doc, ...includedDocs]) {
      for (const fn of src.functions || []) {
        if (fn.name === pragmaEntry.entryName) {
          fnMatches.push({
            uri: fn.uri,
            range: makeRange(fn.line, fn.startChar, fn.line, fn.endChar),
          });
        }
      }
    }
    if (fnMatches.length === 1) return fnMatches[0];
    if (fnMatches.length > 1) return fnMatches;
  }

  // 3. Go to definition on member access `var.field`
  const lineText = doc.lines[position.line] ?? "";
  const wordInfo = getWordAtPosition(lineText, position.character);
  if (!wordInfo) return null;

  const includedDocs = symbolStore.collectIncludedSymbols(doc, openDocsByPath);
  const memberHit = resolveMemberAtPosition(
    doc,
    position.line,
    wordInfo,
    includedDocs,
    workspaceIndex,
    openDocsByPath
  );
  if (memberHit && memberHit.kind === "field") {
    const f = memberHit.field;
    return {
      uri: f.uri,
      range: makeRange(f.line, f.startChar, f.line, f.endChar),
    };
  }

  // 4. Go to definition on symbol (supports multiple overloads + workspace fallback!)
  let matches = findSymbolMatches(
    wordInfo.word,
    doc,
    position.line,
    symbolStore,
    openDocsByPath
  );
  if (matches.length === 0 && workspaceIndex) {
    matches = workspaceIndex.findDefinitionsByName(wordInfo.word, openDocsByPath);
  }
  if (matches.length === 0) return null;

  const otherMatches = matches.filter(
    ({ sym }) =>
      sym.uri !== doc.uri ||
      sym.line !== position.line ||
      position.character < sym.startChar ||
      position.character > sym.endChar
  );
  const candidates = otherMatches.length > 0 ? otherMatches : matches;

  // If all top candidates are function overloads of the same name, return all of them
  const fnCandidates = candidates.filter((m) => m.kind === "function");
  if (fnCandidates.length > 1 && candidates[0].kind === "function") {
    return fnCandidates.map(({ sym }) => ({
      uri: sym.uri,
      range: makeRange(sym.line, sym.startChar, sym.line, sym.endChar),
    }));
  }

  const preferred = candidates[0];
  return {
    uri: preferred.sym.uri,
    range: makeRange(
      preferred.sym.line,
      preferred.sym.startChar,
      preferred.sym.line,
      preferred.sym.endChar
    ),
  };
}

export function getHover(
  doc,
  position,
  includeResolver,
  symbolStore,
  openDocsByPath,
  workspaceIndex = null
) {
  // 1. Hover on #include / #include_with_pragmas target
  const inc = getIncludeAtPosition(doc, position.line, position.character);
  if (inc) {
    const resolved = includeResolver.resolve(inc.target, doc.filePath);
    const md = resolved
      ? `**Include resolved**\n\n\`${resolved}\``
      : `**Include not found**: \`${inc.target}\`\n\nCheck \`includeDirs\`, \`unityProjectRoot\`, \`unityEditorPath\`, or \`unrealEngineRoot\` in Zed \`settings.json\`.`;
    return {
      contents: { kind: "markdown", value: md },
      range: makeRange(inc.line, inc.startChar, inc.line, inc.endChar),
    };
  }

  const lineText = doc.lines[position.line] ?? "";

  // 1b. Hover on #endif -> show matching #if / #ifdef / #ifndef condition & line
  if (/^\s*#\s*endif\b/.test(lineText)) {
    const matchingBlock = (doc.ppBlocks || []).find((b) => b.endLine === position.line);
    if (matchingBlock) {
      const condText = matchingBlock.condition
        ? `${matchingBlock.kind} ${matchingBlock.condition}`
        : matchingBlock.kind;
      return {
        contents: {
          kind: "markdown",
          value: `Closes \`${condText}\` *(line ${matchingBlock.startLine + 1})*`,
        },
        range: makeRange(position.line, 0, position.line, lineText.length),
      };
    }
  }

  const wordInfo = getWordAtPosition(lineText, position.character);
  if (!wordInfo) return null;

  // 1c. Hover on ENDHLSL / ENDCG -> show matching HLSLPROGRAM / HLSLINCLUDE / CGPROGRAM block
  if (doc.shaderLab && (wordInfo.word === "ENDHLSL" || wordInfo.word === "ENDCG")) {
    const matchingBlock = (doc.shaderLab.codeBlocks || []).find(
      (b) => b.endLine === position.line
    );
    if (matchingBlock) {
      return {
        contents: {
          kind: "markdown",
          value: `Closes \`${matchingBlock.startKeyword}\` *(line ${matchingBlock.startLine + 1})*`,
        },
        range: makeRange(position.line, wordInfo.start, position.line, wordInfo.end),
      };
    }
  }

  const includedDocs = symbolStore.collectIncludedSymbols(doc, openDocsByPath);

  // 2. Hover on member access `var.field`, `_Buf[i].field`, `Call().field`, or `tex.Sample`
  const memberHit = resolveMemberAtPosition(
    doc,
    position.line,
    wordInfo,
    includedDocs,
    workspaceIndex,
    openDocsByPath
  );
  if (memberHit) {
    if (memberHit.kind === "field") {
      const origin =
        memberHit.src.uri === doc.uri ? "current file" : path.basename(memberHit.src.filePath);
      const md = `\`\`\`hlsl\n${memberHit.field.signature}\n\`\`\`\n\n*Field of \`struct ${memberHit.struct.name}\` in \`${origin}\` (line ${memberHit.field.line + 1})*`;
      return {
        contents: { kind: "markdown", value: md },
        range: makeRange(position.line, wordInfo.start, position.line, wordInfo.end),
      };
    }
    if (memberHit.kind === "resourceMethod") {
      const [, sig, desc] = memberHit.method;
      const md = `\`\`\`hlsl\n${memberHit.ownerType}.${sig}\n\`\`\`\n\n${desc}`;
      return {
        contents: { kind: "markdown", value: md },
        range: makeRange(position.line, wordInfo.start, position.line, wordInfo.end),
      };
    }
  }

  // 3. Hover on project / local symbols (with workspace fallback for standalone headers!)
  let matches = findSymbolMatches(
    wordInfo.word,
    doc,
    position.line,
    symbolStore,
    openDocsByPath
  );
  let fromWorkspaceFallback = false;
  if (matches.length === 0 && workspaceIndex) {
    matches = workspaceIndex.findDefinitionsByName(wordInfo.word, openDocsByPath);
    fromWorkspaceFallback = matches.length > 0;
  }
  if (matches.length > 0) {
    const primary = matches[0];
    const { sym, src, kind } = primary;
    const origin =
      src.uri === doc.uri ? "current file" : path.basename(src.filePath);
    const viaNote = fromWorkspaceFallback ? " *(workspace)*" : "";
    let md;

    if (kind === "property") {
      md = `**ShaderLab Property** (${origin})\n\n\`\`\`hlsl\n${sym.name} ("${sym.displayName}", ${sym.propType}) = ${sym.defaultValue}\n\`\`\``;
    } else if (kind === "struct" && sym.fields && sym.fields.length > 0) {
      const previewFields = sym.fields
        .slice(0, 12)
        .map((f) => `    ${f.signature};`)
        .join("\n");
      const ellipsis = sym.fields.length > 12 ? `\n    // ... (${sym.fields.length - 12} more)` : "";
      md = `\`\`\`hlsl\nstruct ${sym.name} {\n${previewFields}${ellipsis}\n};\n\`\`\`\n\n*Defined in \`${origin}\` (line ${sym.line + 1})*${viaNote}`;
    } else if (kind === "function") {
      const fnMatches = matches.filter((m) => m.kind === "function").slice(0, 4);
      const sigBlock = fnMatches.map((m) => m.sym.signature).join("\n");
      const extraNote =
        fnMatches.length > 1 ? ` (${fnMatches.length} overloads)` : "";
      md = `\`\`\`hlsl\n${sigBlock}\n\`\`\`\n\n*Defined in \`${origin}\` (line ${sym.line + 1})${extraNote}*${viaNote}`;
    } else if (kind === "variable") {
      const scopeLabel = sym.isParam
        ? "Parameter"
        : sym.scopeStartLine >= 0
          ? "Local variable"
          : "Variable";
      md = `\`\`\`hlsl\n${sym.signature}\n\`\`\`\n\n*${scopeLabel} in \`${origin}\` (line ${sym.line + 1})*${viaNote}`;
    } else if (kind === "typedef") {
      md = `\`\`\`hlsl\n${sym.signature}\n\`\`\`\n\n*Type alias in \`${origin}\` (line ${sym.line + 1})*${viaNote}`;
    } else {
      md = `\`\`\`hlsl\n${sym.signature}\n\`\`\`\n\n*Defined in \`${origin}\` (line ${sym.line + 1})*${viaNote}`;
    }

    return {
      contents: { kind: "markdown", value: md },
      range: makeRange(position.line, wordInfo.start, position.line, wordInfo.end),
    };
  }

  // 4. Built-in hover docs
  const builtin = BUILTIN_HOVER_MAP.get(wordInfo.word);
  if (builtin) {
    return {
      contents: { kind: "markdown", value: builtin },
      range: makeRange(position.line, wordInfo.start, position.line, wordInfo.end),
    };
  }

  return null;
}

/**
 * Finds the enclosing function call `(calleeName, activeParameter, ownerChain)`
 * at `position`, scanning backwards across up to 15 lines.
 */
function findCallContext(doc, position) {
  const codeLines = doc.codeOnlyLines || doc.lines;
  const startLine = Math.max(0, position.line - 15);
  let depthParen = 0;
  let depthBracket = 0;
  let commaCount = 0;

  for (let l = position.line; l >= startLine; l--) {
    const lineStr = codeLines[l] ?? "";
    const endCol = l === position.line ? Math.min(position.character, lineStr.length) : lineStr.length;
    for (let c = endCol - 1; c >= 0; c--) {
      const ch = lineStr[c];
      if (ch === ")") depthParen++;
      else if (ch === "]") depthBracket++;
      else if (ch === "[") depthBracket = Math.max(0, depthBracket - 1);
      else if (ch === "(") {
        if (depthParen === 0) {
          const beforeParen = lineStr.slice(0, c);
          const memberCall = beforeParen.match(
            /([A-Za-z_]\w*(?:\s*\.\s*[A-Za-z_]\w*)*)\s*\.\s*([A-Za-z_]\w*)\s*$/
          );
          if (memberCall) {
            return {
              callee: memberCall[2],
              ownerSegments: memberCall[1].split(/\s*\.\s*/).filter(Boolean),
              activeParameter: commaCount,
            };
          }
          const directCall = beforeParen.match(/([A-Za-z_]\w*)\s*$/);
          if (!directCall) return null;
          const callee = directCall[1];
          if (callee === "if" || callee === "for" || callee === "while" || callee === "switch") {
            return null;
          }
          return {
            callee,
            ownerSegments: null,
            activeParameter: commaCount,
          };
        }
        depthParen--;
      } else if (ch === "," && depthParen === 0 && depthBracket === 0) {
        commaCount++;
      } else if (ch === ";" && depthParen === 0) {
        return null;
      }
    }
  }
  return null;
}

function splitParamLabels(rawParams) {
  if (!rawParams || !rawParams.trim()) return [];
  const parts = [];
  let depthAngle = 0;
  let depthParen = 0;
  let start = 0;
  for (let i = 0; i < rawParams.length; i++) {
    const ch = rawParams[i];
    if (ch === "<") depthAngle++;
    else if (ch === ">") depthAngle = Math.max(0, depthAngle - 1);
    else if (ch === "(") depthParen++;
    else if (ch === ")") depthParen = Math.max(0, depthParen - 1);
    else if (ch === "," && depthAngle === 0 && depthParen === 0) {
      const seg = rawParams.slice(start, i).trim();
      if (seg) parts.push(seg);
      start = i + 1;
    }
  }
  const tail = rawParams.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

export function getSignatureHelp(doc, position, symbolStore, openDocsByPath) {
  const ctx = findCallContext(doc, position);
  if (!ctx) return null;

  const includedDocs = symbolStore.collectIncludedSymbols(doc, openDocsByPath);
  const signatures = [];

  // 1. Resource method call e.g. `tex.Sample(`
  if (ctx.ownerSegments) {
    const ownerType = resolveMemberChainType(
      ctx.ownerSegments,
      doc,
      position.line,
      includedDocs
    );
    const methods = ownerType ? RESOURCE_METHODS[ownerType] : null;
    if (methods) {
      for (const [name, sig, desc] of methods) {
        if (name !== ctx.callee) continue;
        const lp = sig.indexOf("(");
        const rp = sig.lastIndexOf(")");
        const params = lp >= 0 && rp > lp ? splitParamLabels(sig.slice(lp + 1, rp)) : [];
        signatures.push({
          label: `${ownerType}.${sig}`,
          documentation: desc,
          parameters: params.map((p) => ({ label: p })),
        });
      }
    }
  } else {
    // 2. Project & included functions (supports overloads)
    for (const src of [doc, ...includedDocs]) {
      const origin = src.uri === doc.uri ? "current file" : path.basename(src.filePath);
      for (const fn of src.functions || []) {
        if (fn.name !== ctx.callee) continue;
        const params = splitParamLabels(fn.params);
        signatures.push({
          label: fn.signature,
          documentation: `Defined in ${origin} (line ${fn.line + 1})`,
          parameters: params.map((p) => ({ label: p })),
        });
      }
      // Function-like macros: `#define FOO(a, b) ...`
      for (const mac of src.macros || []) {
        if (mac.name !== ctx.callee || !mac.params) continue;
        const inner = mac.params.slice(1, -1);
        const params = splitParamLabels(inner);
        signatures.push({
          label: `${mac.name}${mac.params}`,
          documentation: mac.signature,
          parameters: params.map((p) => ({ label: p })),
        });
      }
    }

    // 3. Built-in HLSL intrinsics & engine macros
    const builtinSig = BUILTIN_SIGNATURES.get(ctx.callee);
    if (builtinSig) {
      signatures.push({
        label: builtinSig.label,
        documentation: builtinSig.documentation,
        parameters: builtinSig.params.map((p) => ({ label: p })),
      });
    }
  }

  if (signatures.length === 0) return null;

  // Prefer the first overload with enough parameters for activeParameter
  let activeSignature = 0;
  for (let i = 0; i < signatures.length; i++) {
    if (signatures[i].parameters.length > ctx.activeParameter) {
      activeSignature = i;
      break;
    }
  }

  const chosen = signatures[activeSignature];
  const activeParameter =
    chosen.parameters.length > 0
      ? Math.min(ctx.activeParameter, chosen.parameters.length - 1)
      : 0;

  return {
    signatures,
    activeSignature,
    activeParameter,
  };
}

function findWordOccurrencesInDoc(doc, word, scopeStartLine = 0, scopeEndLine = Number.MAX_SAFE_INTEGER) {
  const codeLines = doc.codeOnlyLines || doc.lines;
  const ranges = [];
  const start = Math.max(0, scopeStartLine);
  const end = Math.min(codeLines.length - 1, scopeEndLine);
  const wordLen = word.length;

  for (let line = start; line <= end; line++) {
    const text = codeLines[line];
    if (!text) continue;
    let idx = text.indexOf(word);
    while (idx !== -1) {
      const prev = idx > 0 ? text[idx - 1] : "";
      const next = idx + wordLen < text.length ? text[idx + wordLen] : "";
      if (!isIdentChar(prev) && !isIdentChar(next)) {
        ranges.push(makeRange(line, idx, line, idx + wordLen));
      }
      idx = text.indexOf(word, idx + wordLen);
    }
  }
  return ranges;
}

export function getDocumentHighlights(doc, position) {
  const codeLine = (doc.codeOnlyLines || doc.lines)[position.line] ?? "";
  const wordInfo = getWordAtPosition(codeLine, position.character);
  if (!wordInfo) return [];

  const ranges = findWordOccurrencesInDoc(doc, wordInfo.word);
  return ranges.map((range) => ({
    range,
    kind: DocumentHighlightKind.Text,
  }));
}

export function getReferences(
  doc,
  position,
  context,
  symbolStore,
  openDocsByPath,
  workspaceIndex = null
) {
  const codeLine = (doc.codeOnlyLines || doc.lines)[position.line] ?? "";
  const wordInfo = getWordAtPosition(codeLine, position.character);
  if (!wordInfo) return [];

  const includeDeclaration = context?.includeDeclaration !== false;
  const matches = findSymbolMatches(
    wordInfo.word,
    doc,
    position.line,
    symbolStore,
    openDocsByPath
  );

  // If the symbol is a function-local variable or param, restrict references to that function
  const localMatch = matches.find(
    (m) => m.kind === "variable" && m.src.uri === doc.uri && m.sym.scopeStartLine >= 0
  );
  if (localMatch) {
    const ranges = findWordOccurrencesInDoc(
      doc,
      wordInfo.word,
      localMatch.sym.scopeStartLine,
      localMatch.sym.scopeEndLine >= 0 ? localMatch.sym.scopeEndLine : doc.lines.length - 1
    );
    return ranges
      .filter(
        (r) =>
          includeDeclaration ||
          r.start.line !== localMatch.sym.line ||
          r.start.character !== localMatch.sym.startChar
      )
      .map((range) => ({ uri: doc.uri, range }));
  }

  // Otherwise search current doc, open docs, included docs, and workspace shader docs
  const docsToSearch = new Map();
  docsToSearch.set(doc.uri, doc);
  for (const openDoc of openDocsByPath.values()) {
    docsToSearch.set(openDoc.uri, openDoc);
  }
  for (const incDoc of symbolStore.collectIncludedSymbols(doc, openDocsByPath)) {
    docsToSearch.set(incDoc.uri, incDoc);
  }
  if (workspaceIndex) {
    for (const wsDoc of workspaceIndex.getAllDocs(openDocsByPath)) {
      docsToSearch.set(wsDoc.uri, wsDoc);
    }
  }

  const declKeys = new Set();
  if (!includeDeclaration) {
    for (const { sym } of matches) {
      declKeys.add(`${sym.uri}:${sym.line}:${sym.startChar}`);
    }
  }

  const locations = [];
  for (const targetDoc of docsToSearch.values()) {
    const ranges = findWordOccurrencesInDoc(targetDoc, wordInfo.word);
    for (const range of ranges) {
      if (!includeDeclaration) {
        const key = `${targetDoc.uri}:${range.start.line}:${range.start.character}`;
        if (declKeys.has(key)) continue;
      }
      locations.push({ uri: targetDoc.uri, range });
    }
  }
  return locations;
}

export function prepareRename(doc, position, symbolStore, openDocsByPath) {
  const codeLine = (doc.codeOnlyLines || doc.lines)[position.line] ?? "";
  const wordInfo = getWordAtPosition(codeLine, position.character);
  if (!wordInfo) return null;
  if (BUILTIN_NAMES.has(wordInfo.word)) return null;

  const matches = findSymbolMatches(
    wordInfo.word,
    doc,
    position.line,
    symbolStore,
    openDocsByPath
  );
  if (matches.length === 0) return null;

  return {
    range: makeRange(position.line, wordInfo.start, position.line, wordInfo.end),
    placeholder: wordInfo.word,
  };
}

export function getRenameEdits(doc, position, newName, symbolStore, openDocsByPath) {
  if (!newName || !/^[A-Za-z_]\w*$/.test(newName)) return null;
  const prep = prepareRename(doc, position, symbolStore, openDocsByPath);
  if (!prep) return null;

  const oldName = prep.placeholder;
  const matches = findSymbolMatches(
    oldName,
    doc,
    position.line,
    symbolStore,
    openDocsByPath
  );

  // Scoped rename for function-local variables & parameters
  const localMatch = matches.find(
    (m) => m.kind === "variable" && m.src.uri === doc.uri && m.sym.scopeStartLine >= 0
  );
  if (localMatch) {
    const ranges = findWordOccurrencesInDoc(
      doc,
      oldName,
      localMatch.sym.scopeStartLine,
      localMatch.sym.scopeEndLine >= 0 ? localMatch.sym.scopeEndLine : doc.lines.length - 1
    );
    return {
      changes: {
        [doc.uri]: ranges.map((range) => ({ range, newText: newName })),
      },
    };
  }

  // Top-level symbol: rename across current doc + open docs (never silently rewrite external package caches)
  const changes = {};
  const docsToEdit = new Map();
  docsToEdit.set(doc.uri, doc);
  for (const openDoc of openDocsByPath.values()) {
    docsToEdit.set(openDoc.uri, openDoc);
  }

  for (const targetDoc of docsToEdit.values()) {
    const ranges = findWordOccurrencesInDoc(targetDoc, oldName);
    if (ranges.length > 0) {
      changes[targetDoc.uri] = ranges.map((range) => ({ range, newText: newName }));
    }
  }

  return Object.keys(changes).length > 0 ? { changes } : null;
}

function buildCodeSymbols(doc) {
  const items = [];

  for (const st of doc.structs || []) {
    const endLine = Math.max(st.line, st.endLine ?? st.line);
    const children = (st.fields || []).map((f) => ({
      name: f.name,
      detail: f.type + (f.semantic ? ` : ${f.semantic}` : ""),
      kind: SymbolKind.Field,
      range: makeRange(f.line, f.startChar, f.line, f.endChar),
      selectionRange: makeRange(f.line, f.startChar, f.line, f.endChar),
    }));
    items.push({
      line: st.line,
      symbol: {
        name: st.name,
        kind: SymbolKind.Struct,
        range: makeRange(st.line, 0, endLine, getLineEndChar(doc, endLine)),
        selectionRange: makeRange(st.line, st.startChar, st.line, st.endChar),
        children: children.length > 0 ? children : undefined,
      },
    });
  }

  for (const cb of doc.cbuffers || []) {
    const endLine = Math.max(cb.line, cb.endLine ?? cb.line);
    const children = (cb.fields || []).map((f) => ({
      name: f.name,
      detail: f.type,
      kind: SymbolKind.Field,
      range: makeRange(f.line, f.startChar, f.line, f.endChar),
      selectionRange: makeRange(f.line, f.startChar, f.line, f.endChar),
    }));
    items.push({
      line: cb.line,
      symbol: {
        name: cb.name,
        kind: SymbolKind.Module,
        range: makeRange(cb.line, 0, endLine, getLineEndChar(doc, endLine)),
        selectionRange: makeRange(cb.line, cb.startChar, cb.line, cb.endChar),
        children: children.length > 0 ? children : undefined,
      },
    });
  }

  for (const fn of doc.functions || []) {
    const endLine = Math.max(fn.line, fn.endLine ?? fn.line);
    items.push({
      line: fn.line,
      symbol: {
        name: fn.name,
        detail: `(${fn.params}) -> ${fn.returnType}`,
        kind: SymbolKind.Function,
        range: makeRange(fn.line, 0, endLine, getLineEndChar(doc, endLine)),
        selectionRange: makeRange(fn.line, fn.startChar, fn.line, fn.endChar),
      },
    });
  }

  for (const mac of doc.macros || []) {
    const endLine = Math.max(mac.line, mac.endLine ?? mac.line);
    items.push({
      line: mac.line,
      symbol: {
        name: mac.name,
        detail: mac.params || mac.body,
        kind: SymbolKind.Constant,
        range: makeRange(mac.line, 0, endLine, getLineEndChar(doc, endLine)),
        selectionRange: makeRange(mac.line, mac.startChar, mac.line, mac.endChar),
      },
    });
  }

  items.sort((a, b) => a.line - b.line);
  return items;
}

export function getDocumentSymbols(doc) {
  const codeItems = buildCodeSymbols(doc);

  if (!doc.shaderLab || !doc.shaderLab.sections || doc.shaderLab.sections.length === 0) {
    return codeItems.map((it) => it.symbol);
  }

  // Build hierarchical tree for ShaderLab: Shader -> Properties / SubShader -> Pass -> code symbols
  const nodes = doc.shaderLab.sections.map((sec) => {
    const endLine = Math.max(sec.startLine, sec.endLine);
    return {
      kind: sec.kind,
      startLine: sec.startLine,
      endLine,
      symbol: {
        name: sec.name,
        kind: sec.kind === "Shader" ? SymbolKind.Class : SymbolKind.Namespace,
        range: makeRange(sec.startLine, 0, endLine, getLineEndChar(doc, endLine)),
        selectionRange: makeRange(sec.startLine, 0, sec.startLine, getLineEndChar(doc, sec.startLine)),
        children: [],
      },
    };
  });

  // Attach Properties items to the Properties section
  const propNode = nodes.find((n) => n.kind === "Properties");
  const propSymbols = (doc.properties || []).map((prop) => ({
    name: prop.name,
    detail: `${prop.propType} = ${prop.defaultValue}`,
    kind: SymbolKind.Property,
    range: makeRange(prop.line, prop.startChar, prop.line, prop.endChar),
    selectionRange: makeRange(prop.line, prop.startChar, prop.line, prop.endChar),
  }));
  if (propNode) {
    propNode.symbol.children.push(...propSymbols);
  }

  // Nest section nodes by line containment (smallest enclosing container wins)
  const roots = [];
  for (let i = 0; i < nodes.length; i++) {
    const child = nodes[i];
    let parent = null;
    for (let j = i - 1; j >= 0; j--) {
      const cand = nodes[j];
      if (cand.startLine <= child.startLine && cand.endLine >= child.endLine) {
        if (!parent || cand.endLine - cand.startLine < parent.endLine - parent.startLine) {
          parent = cand;
        }
      }
    }
    if (parent) {
      parent.symbol.children.push(child.symbol);
    } else {
      roots.push(child.symbol);
    }
  }

  // Attach HLSL symbols to the innermost enclosing Pass / SubShader / Shader section
  for (const item of codeItems) {
    let container = null;
    for (const node of nodes) {
      if (node.kind === "Properties") continue;
      if (node.startLine <= item.line && node.endLine >= item.line) {
        if (
          !container ||
          node.endLine - node.startLine < container.endLine - container.startLine
        ) {
          container = node;
        }
      }
    }
    if (container) {
      container.symbol.children.push(item.symbol);
    } else {
      roots.push(item.symbol);
    }
  }

  if (!propNode && propSymbols.length > 0) {
    roots.push(...propSymbols);
  }

  return roots;
}

export function getFoldingRanges(doc) {
  const ranges = [];
  const seen = new Set();
  const addRange = (startLine, endLine, kind = "region") => {
    if (typeof startLine !== "number" || typeof endLine !== "number") return;
    if (endLine <= startLine) return;
    const key = `${startLine}:${endLine}`;
    if (seen.has(key)) return;
    seen.add(key);
    ranges.push({ startLine, endLine, kind });
  };

  if (doc.shaderLab) {
    for (const sec of doc.shaderLab.sections || []) {
      addRange(sec.startLine, sec.endLine, "region");
    }
    for (const block of doc.shaderLab.codeBlocks || []) {
      addRange(block.startLine, block.endLine, "region");
    }
  }

  for (const st of doc.structs || []) addRange(st.line, st.endLine, "region");
  for (const cb of doc.cbuffers || []) addRange(cb.line, cb.endLine, "region");
  for (const fn of doc.functions || []) addRange(fn.line, fn.endLine, "region");
  for (const pp of doc.ppBlocks || []) addRange(pp.startLine, pp.endLine, "region");

  ranges.sort((a, b) => a.startLine - b.startLine || b.endLine - a.endLine);
  return ranges;
}

export function getCodeActions(doc, _range, context) {
  const diagnostics = context?.diagnostics || [];
  const actions = [];
  const lastLine = Math.max(0, doc.lines.length - 1);
  const lastCol = (doc.lines[lastLine] ?? "").length;

  for (const diag of diagnostics) {
    const code = typeof diag.code === "string" ? diag.code : "";
    if (code.startsWith("unclosed-block:")) {
      const endKeyword = code.slice("unclosed-block:".length);
      if (endKeyword) {
        const startLine = diag.range?.start?.line ?? 0;
        const indentMatch = (doc.lines[startLine] ?? "").match(/^(\s*)/);
        const indent = indentMatch ? indentMatch[1] : "";
        actions.push({
          title: `Insert missing ${endKeyword}`,
          kind: "quickfix",
          diagnostics: [diag],
          isPreferred: true,
          edit: {
            changes: {
              [doc.uri]: [
                {
                  range: makeRange(lastLine, lastCol, lastLine, lastCol),
                  newText: `\n${indent}${endKeyword}\n`,
                },
              ],
            },
          },
        });
      }
    } else if (code === "unclosed-pp:#endif") {
      const startLine = diag.range?.start?.line ?? 0;
      const indentMatch = (doc.lines[startLine] ?? "").match(/^(\s*)/);
      const indent = indentMatch ? indentMatch[1] : "";
      actions.push({
        title: "Insert missing #endif",
        kind: "quickfix",
        diagnostics: [diag],
        isPreferred: true,
        edit: {
          changes: {
            [doc.uri]: [
              {
                range: makeRange(lastLine, lastCol, lastLine, lastCol),
                newText: `\n${indent}#endif\n`,
              },
            ],
          },
        },
      });
    }
  }

  return actions;
}

export const SEMANTIC_TOKEN_TYPES = [
  "struct",
  "type",
  "function",
  "macro",
  "property",
  "parameter",
  "variable",
];

export const SEMANTIC_TOKEN_MODIFIERS = ["declaration", "readonly"];

function extractParamNameFromLabel(paramLabel) {
  if (!paramLabel) return "";
  let cleaned = paramLabel.split("=")[0].split(":")[0].replace(/\[[^\]]*\]/g, "").trim();
  const tokens = cleaned.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return "";
  const last = tokens[tokens.length - 1];
  return /^[A-Za-z_]\w*$/.test(last) ? last : "";
}

function findSingleLineCalls(codeLine) {
  const calls = [];
  const identRe = /\b([A-Za-z_]\w*)\s*\(/g;
  let match;
  while ((match = identRe.exec(codeLine)) !== null) {
    const callee = match[1];
    if (BUILTIN_NAMES.has(callee) && !BUILTIN_SIGNATURES.has(callee)) continue;
    const openIdx = match.index + match[0].length - 1;
    // Skip if preceded by `.` (member call) or looks like a function definition/declaration
    const beforeCallee = codeLine.slice(0, match.index).trimEnd();
    if (beforeCallee.endsWith(".")) continue;
    if (/^\s*(?:(?:inline|static|extern|export)\s+)*[A-Za-z_]\w*(?:<[^>]+>)?$/.test(beforeCallee)) {
      continue;
    }

    let depth = 1;
    let closeIdx = -1;
    const args = [];
    let argStart = openIdx + 1;

    for (let i = openIdx + 1; i < codeLine.length; i++) {
      const ch = codeLine[i];
      if (ch === "(" || ch === "[" || ch === "{") depth++;
      else if (ch === ")" || ch === "]" || ch === "}") {
        depth--;
        if (depth === 0) {
          closeIdx = i;
          args.push({ text: codeLine.slice(argStart, i), start: argStart });
          break;
        }
      } else if (ch === "," && depth === 1) {
        args.push({ text: codeLine.slice(argStart, i), start: argStart });
        argStart = i + 1;
      }
    }

    if (closeIdx !== -1 && args.length >= 2) {
      calls.push({ callee, args });
    }
  }
  return calls;
}

export function getInlayHints(
  doc,
  range,
  symbolStore = null,
  openDocsByPath = new Map(),
  config = {}
) {
  if (config.inlayHints === false) return [];
  const startLine = range?.start?.line ?? 0;
  const endLine = range?.end?.line ?? Math.max(0, doc.lines.length - 1);
  const hints = [];

  // 1. Closing condition hints on `#endif` for blocks spanning >= 6 lines (if no comment already present)
  for (const pp of doc.ppBlocks || []) {
    if (pp.endLine < startLine || pp.endLine > endLine) continue;
    if (pp.endLine - pp.startLine < 6) continue;
    const endText = doc.lines[pp.endLine] ?? "";
    if (!/^\s*#\s*endif\b/.test(endText)) continue;
    if (endText.includes("//") || endText.includes("/*")) continue;
    const cond = pp.condition ? `${pp.kind} ${pp.condition}` : pp.kind;
    const label = cond.length > 48 ? `${cond.slice(0, 45)}...` : cond;
    hints.push({
      position: { line: pp.endLine, character: endText.length },
      label: ` // ${label}`,
      paddingLeft: true,
    });
  }

  // 2. Closing block hints on `ENDHLSL` / `ENDCG` for long ShaderLab code blocks (>= 12 lines)
  if (doc.shaderLab) {
    for (const block of doc.shaderLab.codeBlocks || []) {
      if (block.endLine < startLine || block.endLine > endLine) continue;
      if (block.endLine - block.startLine < 12) continue;
      const endText = doc.lines[block.endLine] ?? "";
      if (!new RegExp(`\\b${block.endKeyword}\\b`).test(endText)) continue;
      if (endText.includes("//") || endText.includes("/*")) continue;
      hints.push({
        position: { line: block.endLine, character: endText.length },
        label: ` // ${block.startKeyword}`,
        paddingLeft: true,
      });
    }
  }

  // 3. Parameter name hints for multi-argument calls (>= 2 args)
  if (config.parameterInlayHints !== false && symbolStore) {
    const includedDocs = symbolStore.collectIncludedSymbols(doc, openDocsByPath);
    const fnMap = new Map();
    for (const src of [doc, ...includedDocs]) {
      for (const fn of src.functions || []) {
        if (!fnMap.has(fn.name)) fnMap.set(fn.name, []);
        fnMap.get(fn.name).push(fn);
      }
    }

    const codeLines = doc.codeOnlyLines || doc.lines;
    const fnDeclLines = new Set((doc.functions || []).map((f) => f.line));

    for (let line = Math.max(0, startLine); line <= Math.min(codeLines.length - 1, endLine); line++) {
      if (doc.shaderLab && !isInsideCodeBlock(doc.shaderLab, line)) continue;
      if (fnDeclLines.has(line)) continue;
      const codeLine = codeLines[line];
      if (!codeLine || !codeLine.includes("(") || /^\s*#/.test(codeLine)) continue;

      const calls = findSingleLineCalls(codeLine);
      for (const call of calls) {
        let paramNames = null;
        const fnOverloads = fnMap.get(call.callee);
        if (fnOverloads && fnOverloads.length > 0) {
          const exact =
            fnOverloads.find((f) => (f.paramsList || []).length === call.args.length) ||
            fnOverloads[0];
          if (exact?.paramsList?.length >= call.args.length) {
            paramNames = exact.paramsList.map((p) => p.name);
          }
        } else if (BUILTIN_SIGNATURES.has(call.callee)) {
          const bSig = BUILTIN_SIGNATURES.get(call.callee);
          if (bSig.params.length >= call.args.length) {
            paramNames = bSig.params.map(extractParamNameFromLabel);
          }
        }
        if (!paramNames) continue;

        for (let a = 0; a < call.args.length; a++) {
          const pName = paramNames[a];
          if (!pName) continue;
          const rawArg = call.args[a].text;
          const trimmed = rawArg.trim();
          if (!trimmed) continue;
          // Skip redundant hints when the argument already ends with the same name (e.g. `IN.normalWS` for `normalWS`)
          const tailIdent = trimmed.match(/([A-Za-z_]\w*)$/)?.[1];
          if (tailIdent && tailIdent.toLowerCase() === pName.toLowerCase()) continue;

          const leadingSpaces = rawArg.length - rawArg.trimStart().length;
          hints.push({
            position: { line, character: call.args[a].start + leadingSpaces },
            label: `${pName}:`,
            kind: 2, // InlayHintKind.Parameter
            paddingRight: true,
          });
        }
      }
    }
  }

  return hints;
}

export function getSemanticTokens(doc, symbolStore, openDocsByPath, config = {}) {
  if (config.semanticTokens === false) return { data: [] };

  const includedDocs = symbolStore.collectIncludedSymbols(doc, openDocsByPath);
  const sources = [doc, ...includedDocs];

  const structNames = new Set();
  const typedefNames = new Set();
  const functionNames = new Set();
  const macroNames = new Set();
  const propertyNames = new Set();
  const resourceNames = new Set();

  for (const src of sources) {
    for (const st of src.structs || []) structNames.add(st.name);
    for (const td of src.typedefs || []) typedefNames.add(td.name);
    for (const fn of src.functions || []) functionNames.add(fn.name);
    for (const mac of src.macros || []) macroNames.add(mac.name);
    for (const prop of src.properties || []) propertyNames.add(prop.name);
    for (const cb of src.cbuffers || []) {
      for (const f of cb.fields || []) propertyNames.add(f.name);
    }
    for (const v of src.variables || []) {
      if (v.scopeStartLine === -1 || v.scopeStartLine === undefined) {
        if (!propertyNames.has(v.name)) resourceNames.add(v.name);
      }
    }
  }

  // Group scoped params & local vars by line range for fast lookup
  const scopedParams = (doc.variables || []).filter((v) => v.isParam && v.scopeStartLine >= 0);
  const scopedLocals = (doc.variables || []).filter((v) => !v.isParam && v.scopeStartLine >= 0);

  const codeLines = doc.codeOnlyLines || doc.lines;
  const data = [];
  let prevLine = 0;
  let prevChar = 0;

  const emitToken = (line, startChar, length, typeIdx, modMask = 0) => {
    const deltaLine = line - prevLine;
    const deltaStart = deltaLine === 0 ? startChar - prevChar : startChar;
    data.push(deltaLine, deltaStart, length, typeIdx, modMask);
    prevLine = line;
    prevChar = startChar;
  };

  const identRe = /[A-Za-z_]\w*/g;

  for (let line = 0; line < codeLines.length; line++) {
    if (doc.shaderLab && !isInsideCodeBlock(doc.shaderLab, line)) continue;
    const text = codeLines[line];
    if (!text) continue;

    // Collect active params/locals on this line
    let activeParamSet = null;
    let activeLocalSet = null;
    for (const p of scopedParams) {
      if (isVariableInScope(p, line)) {
        if (!activeParamSet) activeParamSet = new Set();
        activeParamSet.add(p.name);
      }
    }
    for (const lv of scopedLocals) {
      if (isVariableInScope(lv, line)) {
        if (!activeLocalSet) activeLocalSet = new Set();
        activeLocalSet.add(lv.name);
      }
    }

    identRe.lastIndex = 0;
    let m;
    while ((m = identRe.exec(text)) !== null) {
      const word = m[0];
      const start = m.index;
      // Skip member field names after `.` (keep struct field styling clean)
      if (start > 0 && text[start - 1] === ".") continue;
      if (BUILTIN_NAMES.has(word)) continue;

      let typeIdx = -1;
      let modMask = 0;

      if (activeParamSet && activeParamSet.has(word)) {
        typeIdx = 5; // parameter
      } else if (activeLocalSet && activeLocalSet.has(word)) {
        continue; // leave ordinary local variables to default syntax highlighting
      } else if (structNames.has(word)) {
        typeIdx = 0; // struct
      } else if (typedefNames.has(word)) {
        typeIdx = 1; // type
      } else if (propertyNames.has(word)) {
        typeIdx = 4; // property
      } else if (macroNames.has(word)) {
        typeIdx = 3; // macro
      } else if (functionNames.has(word)) {
        const after = text.slice(start + word.length);
        const isCallOrPragma = /^\s*\(/.test(after) || /^\s*#\s*pragma\b/.test(text);
        if (isCallOrPragma) typeIdx = 2; // function
      } else if (resourceNames.has(word)) {
        typeIdx = 6; // variable
        modMask = 2; // readonly
      }

      if (typeIdx !== -1) {
        emitToken(line, start, word.length, typeIdx, modMask);
      }
    }
  }

  return { data };
}
