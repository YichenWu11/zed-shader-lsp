import path from "node:path";
import {
  BUILTIN_HOVER_MAP,
  CompletionItemKind,
  ENGINE_MACROS,
  HLSL_INTRINSICS,
  HLSL_KEYWORDS,
  HLSL_SEMANTICS,
  HLSL_TYPES,
  PRAGMA_DIRECTIVES,
  SHADERLAB_KEYWORDS,
  SymbolKind,
} from "./builtins.mjs";
import { pathToUri } from "./includes.mjs";
import { isInsideCodeBlock } from "./shaderlab.mjs";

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

function makeRange(line, startChar, endChar) {
  return {
    start: { line, character: startChar },
    end: { line, character: endChar },
  };
}

function getIncludeAtPosition(doc, line, character) {
  const inc = doc.includes.find((item) => item.line === line);
  if (!inc) return null;
  if (character >= inc.startChar && character <= inc.endChar) {
    return inc;
  }
  return null;
}

export function getCompletions(doc, position, includeResolver, symbolStore, openDocsByPath) {
  const lineText = doc.lines[position.line] ?? "";
  const before = lineText.slice(0, position.character);

  // 1. Inside #include "..."
  const incMatch = before.match(/^\s*#\s*include\s*[<"]([^>"]*)$/);
  if (incMatch) {
    const entries = includeResolver.suggestIncludeEntries(incMatch[1], doc.filePath);
    return entries.map((entry) => ({
      label: entry.label,
      kind: entry.isDir ? CompletionItemKind.Folder : CompletionItemKind.File,
      insertText: entry.label,
    }));
  }

  // 2. After #pragma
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

  const wordMatch = before.match(/([A-Za-z_]\w*)$/);
  const prefix = wordMatch ? wordMatch[1].toLowerCase() : "";
  const inCode = isInsideCodeBlock(doc.shaderLab, position.line);

  const items = [];
  const seen = new Set();
  const push = (item) => {
    const key = `${item.kind}:${item.label}`;
    if (seen.has(key)) return;
    if (prefix && !item.label.toLowerCase().startsWith(prefix)) return;
    seen.add(key);
    items.push(item);
  };

  if (doc.shaderLab && !inCode) {
    for (const [kw, desc] of SHADERLAB_KEYWORDS) {
      push({
        label: kw,
        kind: CompletionItemKind.Keyword,
        detail: "ShaderLab",
        documentation: desc,
      });
    }
    return items.slice(0, 100);
  }

  // 3. Project symbols (current file + recursively resolved #includes)
  const includedDocs = symbolStore.collectIncludedSymbols(doc, openDocsByPath);
  for (const source of [doc, ...includedDocs]) {
    const tag = source.uri === doc.uri ? "local" : path.basename(source.filePath);
    for (const fn of source.functions) {
      push({
        label: fn.name,
        kind: CompletionItemKind.Function,
        detail: `${fn.signature} (${tag})`,
      });
    }
    for (const st of source.structs) {
      push({
        label: st.name,
        kind: CompletionItemKind.Struct,
        detail: `${st.signature} (${tag})`,
      });
    }
    for (const cb of source.cbuffers) {
      push({
        label: cb.name,
        kind: CompletionItemKind.Module,
        detail: `${cb.signature} (${tag})`,
      });
    }
    for (const mac of source.macros) {
      push({
        label: mac.name,
        kind: CompletionItemKind.Constant,
        detail: `${mac.signature} (${tag})`,
      });
    }
    for (const prop of source.properties) {
      push({
        label: prop.name,
        kind: CompletionItemKind.Property,
        detail: `ShaderLab Property (${prop.propType})`,
        documentation: `${prop.displayName} = ${prop.defaultValue}`,
      });
    }
  }

  // 4. Built-in HLSL / Engine macros / semantics
  for (const [name, desc] of HLSL_TYPES) {
    push({
      label: name,
      kind: CompletionItemKind.TypeParameter,
      detail: "HLSL type",
      documentation: desc,
    });
  }
  for (const [name, sig, desc] of HLSL_INTRINSICS) {
    push({
      label: name,
      kind: CompletionItemKind.Function,
      detail: sig,
      documentation: desc,
    });
  }
  for (const [name, sig, desc] of ENGINE_MACROS) {
    push({
      label: name,
      kind: CompletionItemKind.Constant,
      detail: sig,
      documentation: desc,
    });
  }
  for (const [name, desc] of HLSL_SEMANTICS) {
    push({
      label: name,
      kind: CompletionItemKind.Constant,
      detail: "HLSL semantic",
      documentation: desc,
    });
  }
  for (const kw of HLSL_KEYWORDS) {
    push({
      label: kw,
      kind: CompletionItemKind.Keyword,
      detail: "HLSL keyword",
    });
  }

  return items.slice(0, 120);
}

function findSymbolMatches(name, doc, symbolStore, openDocsByPath) {
  const includedDocs = symbolStore.collectIncludedSymbols(doc, openDocsByPath);
  const sources = [doc, ...includedDocs];
  const matches = [];

  for (const src of sources) {
    for (const list of [
      src.functions,
      src.structs,
      src.cbuffers,
      src.macros,
      src.properties,
    ]) {
      for (const sym of list) {
        if (sym.name === name) {
          matches.push({ sym, src });
        }
      }
    }
  }
  return matches;
}

export function getDefinition(doc, position, includeResolver, symbolStore, openDocsByPath) {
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

  // 2. Go to definition on symbol
  const lineText = doc.lines[position.line] ?? "";
  const wordInfo = getWordAtPosition(lineText, position.character);
  if (!wordInfo) return null;

  const matches = findSymbolMatches(wordInfo.word, doc, symbolStore, openDocsByPath);
  if (matches.length === 0) return null;

  // Prefer definitions other than the exact identifier under cursor if multiple exist
  const preferred =
    matches.find(
      ({ sym }) =>
        sym.uri !== doc.uri ||
        sym.line !== position.line ||
        position.character < sym.startChar ||
        position.character > sym.endChar
    ) || matches[0];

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

export function getHover(doc, position, includeResolver, symbolStore, openDocsByPath) {
  // 1. Hover on #include target
  const inc = getIncludeAtPosition(doc, position.line, position.character);
  if (inc) {
    const resolved = includeResolver.resolve(inc.target, doc.filePath);
    const md = resolved
      ? `**Include resolved**\n\n\`${resolved}\``
      : `**Include not found**: \`${inc.target}\`\n\nCheck \`includeDirs\`, \`unityProjectRoot\`, or \`unrealEngineRoot\` in Zed \`settings.json\`.`;
    return {
      contents: { kind: "markdown", value: md },
      range: makeRange(inc.line, inc.startChar, inc.line, inc.endChar),
    };
  }

  // 2. Hover on symbol
  const lineText = doc.lines[position.line] ?? "";
  const wordInfo = getWordAtPosition(lineText, position.character);
  if (!wordInfo) return null;

  const matches = findSymbolMatches(wordInfo.word, doc, symbolStore, openDocsByPath);
  if (matches.length > 0) {
    const { sym, src } = matches[0];
    const origin =
      src.uri === doc.uri ? "current file" : path.basename(src.filePath);
    let md;
    if (sym.propType) {
      md = `**ShaderLab Property** (${origin})\n\n\`\`\`hlsl\n${sym.name} ("${sym.displayName}", ${sym.propType}) = ${sym.defaultValue}\n\`\`\``;
    } else {
      md = `\`\`\`hlsl\n${sym.signature}\n\`\`\`\n\n*Defined in \`${origin}\` (line ${sym.line + 1})*`;
    }
    return {
      contents: { kind: "markdown", value: md },
      range: makeRange(position.line, wordInfo.start, position.line, wordInfo.end),
    };
  }

  // 3. Built-in hover docs
  const builtin = BUILTIN_HOVER_MAP.get(wordInfo.word);
  if (builtin) {
    return {
      contents: { kind: "markdown", value: builtin },
      range: makeRange(position.line, wordInfo.start, position.line, wordInfo.end),
    };
  }

  return null;
}

export function getDocumentSymbols(doc) {
  const symbols = [];

  if (doc.shaderLab) {
    for (const sec of doc.shaderLab.sections) {
      const endLine = Math.max(sec.startLine, sec.endLine);
      symbols.push({
        name: sec.name,
        kind: sec.kind === "Shader" ? SymbolKind.Class : SymbolKind.Namespace,
        range: makeRange(sec.startLine, 0, endLine, 0),
        selectionRange: makeRange(sec.startLine, 0, sec.startLine, 0),
      });
    }
    for (const prop of doc.properties) {
      symbols.push({
        name: prop.name,
        detail: `${prop.propType} = ${prop.defaultValue}`,
        kind: SymbolKind.Property,
        range: makeRange(prop.line, prop.startChar, prop.line, prop.endChar),
        selectionRange: makeRange(prop.line, prop.startChar, prop.line, prop.endChar),
      });
    }
  }

  for (const st of doc.structs) {
    symbols.push({
      name: st.name,
      kind: SymbolKind.Struct,
      range: makeRange(st.line, st.startChar, st.line, st.endChar),
      selectionRange: makeRange(st.line, st.startChar, st.line, st.endChar),
    });
  }
  for (const cb of doc.cbuffers) {
    symbols.push({
      name: cb.name,
      kind: SymbolKind.Module,
      range: makeRange(cb.line, cb.startChar, cb.line, cb.endChar),
      selectionRange: makeRange(cb.line, cb.startChar, cb.line, cb.endChar),
    });
  }
  for (const fn of doc.functions) {
    symbols.push({
      name: fn.name,
      detail: `(${fn.params}) -> ${fn.returnType}`,
      kind: SymbolKind.Function,
      range: makeRange(fn.line, fn.startChar, fn.line, fn.endChar),
      selectionRange: makeRange(fn.line, fn.startChar, fn.line, fn.endChar),
    });
  }
  for (const mac of doc.macros) {
    symbols.push({
      name: mac.name,
      detail: mac.params || mac.body,
      kind: SymbolKind.Constant,
      range: makeRange(mac.line, mac.startChar, mac.line, mac.endChar),
      selectionRange: makeRange(mac.line, mac.startChar, mac.line, mac.endChar),
    });
  }

  return symbols;
}
