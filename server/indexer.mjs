import fs from "node:fs";
import path from "node:path";
import { maskComments, maskCommentsAndStrings, parseShaderLab } from "./shaderlab.mjs";
import { pathToUri, uriToPath } from "./includes.mjs";

const CONTROL_WORDS = new Set([
  "if", "else", "for", "while", "do", "switch", "case", "default", "return",
  "discard", "break", "continue", "sizeof", "defined", "cbuffer", "tbuffer",
  "struct", "class", "typedef", "namespace", "Shader", "Properties",
  "SubShader", "Pass", "Tags", "LOD", "FallBack", "Fallback", "Stencil",
  "Blend", "BlendOp", "ZTest", "ZWrite", "Cull", "ColorMask", "Offset",
]);

const QUALIFIERS = new Set([
  "inline", "static", "extern", "export", "groupshared", "precise", "linear",
  "centroid", "nointerpolation", "noperspective", "sample", "const", "uniform",
  "volatile", "row_major", "column_major", "snorm", "unorm", "in", "out",
  "inout", "point", "line", "triangle", "lineadj", "triangleadj", "globallycoherent",
]);

const UNITY_TEXTURE_MACROS = new Map([
  ["TEXTURE2D", "Texture2D"],
  ["TEXTURE2D_X", "Texture2D"],
  ["TEXTURE2D_X_HALF", "Texture2D"],
  ["TEXTURE2D_X_FLOAT", "Texture2D"],
  ["TEXTURE2D_HALF", "Texture2D"],
  ["TEXTURE2D_FLOAT", "Texture2D"],
  ["TEXTURE2D_SHADOW", "Texture2D"],
  ["TEXTURE2D_ARRAY", "Texture2DArray"],
  ["TEXTURE2D_ARRAY_SHADOW", "Texture2DArray"],
  ["TEXTURE2D_MS", "Texture2DMS"],
  ["TEXTURE2D_X_MS", "Texture2DMS"],
  ["TEXTURE3D", "Texture3D"],
  ["TEXTURE3D_FLOAT", "Texture3D"],
  ["TEXTURECUBE", "TextureCube"],
  ["TEXTURECUBE_ARRAY", "TextureCubeArray"],
  ["SAMPLER", "SamplerState"],
  ["SAMPLER_CMP", "SamplerComparisonState"],
  ["DECLARE_TEX2D", "Texture2D"],
  ["DECLARE_TEX2D_NOSAMPLER", "Texture2D"],
  ["DECLARE_TEX2DARRAY", "Texture2DArray"],
  ["DECLARE_TEXCUBE", "TextureCube"],
]);

const UNITY_PAIR_MACROS = new Map([
  ["TEXTURE2D_SAMPLER2D", ["Texture2D", "SamplerState"]],
  ["TEXTURE2D_X_SAMPLER2D", ["Texture2D", "SamplerState"]],
  ["TEXTURE2D_SHADOW_SAMPLER2D_SHADOW", ["Texture2D", "SamplerComparisonState"]],
  ["TEXTURE2D_ARRAY_SAMPLER2D_ARRAY", ["Texture2DArray", "SamplerState"]],
  ["TEXTURE3D_SAMPLER3D", ["Texture3D", "SamplerState"]],
  ["TEXTURECUBE_SAMPLER_CUBE", ["TextureCube", "SamplerState"]],
  ["TEXTURE2D_PARAM", ["Texture2D", "SamplerState"]],
  ["TEXTURE2D_ARRAY_PARAM", ["Texture2DArray", "SamplerState"]],
  ["TEXTURE3D_PARAM", ["Texture3D", "SamplerState"]],
  ["TEXTURECUBE_PARAM", ["TextureCube", "SamplerState"]],
]);

const PRAGMA_ENTRY_KINDS = new Set([
  "vertex",
  "fragment",
  "geometry",
  "hull",
  "domain",
  "kernel",
]);

const PRAGMA_KEYWORD_DIRECTIVES = new Set([
  "multi_compile",
  "multi_compile_local",
  "multi_compile_vertex",
  "multi_compile_fragment",
  "multi_compile_local_vertex",
  "multi_compile_local_fragment",
  "shader_feature",
  "shader_feature_local",
  "shader_feature_vertex",
  "shader_feature_fragment",
  "shader_feature_local_vertex",
  "shader_feature_local_fragment",
]);

export function isShaderLabPath(filePath) {
  return path.extname(filePath || "").toLowerCase() === ".shader";
}

export function stripTypeTemplate(typeStr) {
  if (!typeStr) return "";
  const trimmed = typeStr.trim();
  const lt = trimmed.indexOf("<");
  return lt >= 0 ? trimmed.slice(0, lt).trim() : trimmed;
}

export function extractTemplateArg(typeStr) {
  if (!typeStr) return "";
  const lt = typeStr.indexOf("<");
  const gt = typeStr.lastIndexOf(">");
  if (lt === -1 || gt <= lt) return "";
  return typeStr.slice(lt + 1, gt).trim();
}

function splitTopLevelCommas(text) {
  const parts = [];
  let depthParen = 0;
  let depthAngle = 0;
  let depthBracket = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "(") depthParen++;
    else if (ch === ")") depthParen = Math.max(0, depthParen - 1);
    else if (ch === "<") depthAngle++;
    else if (ch === ">") depthAngle = Math.max(0, depthAngle - 1);
    else if (ch === "[") depthBracket++;
    else if (ch === "]") depthBracket = Math.max(0, depthBracket - 1);
    else if (ch === "," && depthParen === 0 && depthAngle === 0 && depthBracket === 0) {
      parts.push({ text: text.slice(start, i), offset: start });
      start = i + 1;
    }
  }
  if (start <= text.length) {
    parts.push({ text: text.slice(start), offset: start });
  }
  return parts;
}

function parseSingleParam(rawParam) {
  // Strip default value (= ...) and semantic (: SEMANTIC)
  let working = rawParam;
  const eqIdx = working.indexOf("=");
  if (eqIdx >= 0) working = working.slice(0, eqIdx);
  let semantic = "";
  const colonIdx = working.indexOf(":");
  if (colonIdx >= 0) {
    semantic = working.slice(colonIdx + 1).trim();
    working = working.slice(0, colonIdx);
  }
  // Strip array suffix [N]
  working = working.replace(/\[[^\]]*\]/g, " ").trim();
  if (!working || working === "void") return null;

  // Tokenize keeping template args attached to type (e.g. RWTexture2D<float4>)
  const tokens = [];
  let cur = "";
  let angleDepth = 0;
  for (let i = 0; i < working.length; i++) {
    const ch = working[i];
    if (ch === "<") {
      angleDepth++;
      cur += ch;
    } else if (ch === ">") {
      angleDepth = Math.max(0, angleDepth - 1);
      cur += ch;
    } else if (/\s/.test(ch) && angleDepth === 0) {
      if (cur) {
        tokens.push(cur);
        cur = "";
      }
    } else {
      cur += ch;
    }
  }
  if (cur) tokens.push(cur);

  // Filter leading qualifiers
  const qualifiers = [];
  let idx = 0;
  while (idx < tokens.length && QUALIFIERS.has(tokens[idx])) {
    qualifiers.push(tokens[idx]);
    idx++;
  }
  const rest = tokens.slice(idx);
  if (rest.length < 2) return null;

  const name = rest[rest.length - 1];
  const type = rest.slice(0, rest.length - 1).join(" ");
  if (!/^[A-Za-z_]\w*$/.test(name) || CONTROL_WORDS.has(name)) return null;

  return {
    name,
    type,
    baseType: stripTypeTemplate(type),
    elementType: stripTypeTemplate(extractTemplateArg(type)),
    qualifiers,
    semantic,
  };
}

function parseParamsWithLocations(rawParams, spanStartLine, spanLines, firstLineOffset, uri) {
  const parts = splitTopLevelCommas(rawParams);
  const parsed = [];

  // Map flat offset in rawParams (which joins lines with "\n") back to (line, col)
  const lineOffsets = [0];
  for (let i = 0; i < rawParams.length; i++) {
    if (rawParams[i] === "\n") lineOffsets.push(i + 1);
  }
  const locateName = (partOffset, partText, name) => {
    const nameMatch = new RegExp(`\\b${name}\\b`).exec(partText);
    const flatIdx = partOffset + (nameMatch ? nameMatch.index : 0);
    let relLine = 0;
    for (let i = lineOffsets.length - 1; i >= 0; i--) {
      if (flatIdx >= lineOffsets[i]) {
        relLine = i;
        break;
      }
    }
    const colInSegment = flatIdx - lineOffsets[relLine];
    const line = spanStartLine + relLine;
    const startChar = relLine === 0 ? firstLineOffset + colInSegment : colInSegment;
    return { line, startChar, endChar: startChar + name.length };
  };

  for (const part of parts) {
    // Handle Unity 2-arg parameter macros like `TEXTURE2D_PARAM(_MainTex, sampler_MainTex)`
    const pairParam = part.text.match(
      /^\s*([A-Za-z_]\w*)\s*\(\s*([A-Za-z_]\w*)\s*,\s*([A-Za-z_]\w*)\s*\)\s*$/
    );
    if (pairParam && UNITY_PAIR_MACROS.has(pairParam[1])) {
      const [texType, sampType] = UNITY_PAIR_MACROS.get(pairParam[1]);
      for (const [varName, varType] of [
        [pairParam[2], texType],
        [pairParam[3], sampType],
      ]) {
        const loc = locateName(part.offset, part.text, varName);
        parsed.push({
          name: varName,
          type: varType,
          baseType: varType,
          qualifiers: [],
          semantic: "",
          ...loc,
          signature: `${varType} ${varName} (from ${pairParam[1]})`,
          isParam: true,
          uri,
        });
      }
      continue;
    }

    const info = parseSingleParam(part.text);
    if (!info) continue;
    const loc = locateName(part.offset, part.text, info.name);
    const qualPrefix = info.qualifiers.length ? `${info.qualifiers.join(" ")} ` : "";
    const semSuffix = info.semantic ? ` : ${info.semantic}` : "";
    parsed.push({
      ...info,
      ...loc,
      signature: `${qualPrefix}${info.type} ${info.name}${semSuffix}`,
      isParam: true,
      uri,
    });
  }
  return parsed;
}

function parseVariableDeclarations(code, lineIdx, uri, scopeStartLine = -1, scopeEndLine = -1) {
  const trimmed = code.trim();
  if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("return ") || trimmed.startsWith("else")) {
    return [];
  }
  // Skip control statements
  const firstWord = trimmed.match(/^([A-Za-z_]\w*)/)?.[1];
  if (firstWord && CONTROL_WORDS.has(firstWord)) return [];

  // Unity / UE single-arg resource macros: TEXTURE2D(_BaseMap); SAMPLER(sampler_BaseMap);
  const texMacro = code.match(/^\s*([A-Za-z_]\w*)\s*\(\s*([A-Za-z_]\w*)\s*\)\s*;?\s*$/);
  if (texMacro && UNITY_TEXTURE_MACROS.has(texMacro[1])) {
    const macroName = texMacro[1];
    const varName = texMacro[2];
    const type = UNITY_TEXTURE_MACROS.get(macroName);
    const startChar = code.indexOf(varName, texMacro.index + macroName.length);
    return [
      {
        name: varName,
        type,
        baseType: type,
        semantic: "",
        line: lineIdx,
        startChar: Math.max(0, startChar),
        endChar: Math.max(0, startChar) + varName.length,
        signature: `${macroName}(${varName}) // ${type}`,
        scopeStartLine,
        scopeEndLine,
        uri,
      },
    ];
  }

  // Unity / PostProcessing 2-arg resource macros: TEXTURE2D_SAMPLER2D(_MainTex, sampler_MainTex);
  const pairMacro = code.match(
    /^\s*([A-Za-z_]\w*)\s*\(\s*([A-Za-z_]\w*)\s*,\s*([A-Za-z_]\w*)\s*\)\s*;?\s*$/
  );
  if (pairMacro && UNITY_PAIR_MACROS.has(pairMacro[1])) {
    const macroName = pairMacro[1];
    const [texType, sampType] = UNITY_PAIR_MACROS.get(macroName);
    const texName = pairMacro[2];
    const sampName = pairMacro[3];
    const texStart = code.indexOf(texName, pairMacro.index + macroName.length);
    const sampStart = code.indexOf(sampName, Math.max(0, texStart) + texName.length);
    return [
      {
        name: texName,
        type: texType,
        baseType: texType,
        semantic: "",
        line: lineIdx,
        startChar: Math.max(0, texStart),
        endChar: Math.max(0, texStart) + texName.length,
        signature: `${macroName}(${texName}, ${sampName}) // ${texType}`,
        scopeStartLine,
        scopeEndLine,
        uri,
      },
      {
        name: sampName,
        type: sampType,
        baseType: sampType,
        semantic: "",
        line: lineIdx,
        startChar: Math.max(0, sampStart),
        endChar: Math.max(0, sampStart) + sampName.length,
        signature: `${macroName}(${texName}, ${sampName}) // ${sampType}`,
        scopeStartLine,
        scopeEndLine,
        uri,
      },
    ];
  }

  // RW_TEXTURE2D(float4, _Result);
  const rwMacro = code.match(/^\s*(RW_TEXTURE\w+)\s*\(\s*([^,]+?)\s*,\s*([A-Za-z_]\w*)\s*\)\s*;?\s*$/);
  if (rwMacro) {
    const varName = rwMacro[3];
    const type = `RWTexture2D<${rwMacro[2].trim()}>`;
    const startChar = code.indexOf(varName, rwMacro.index + rwMacro[1].length);
    return [
      {
        name: varName,
        type,
        baseType: "RWTexture2D",
        semantic: "",
        line: lineIdx,
        startChar: Math.max(0, startChar),
        endChar: Math.max(0, startChar) + varName.length,
        signature: `${rwMacro[1]}(${rwMacro[2].trim()}, ${varName})`,
        scopeStartLine,
        scopeEndLine,
        uri,
      },
    ];
  }

  // Standard HLSL declaration: [qualifiers] Type name [array] [: SEMANTIC] [= expr] ;
  const declMatch = code.match(
    /^(\s*(?:(?:inline|static|extern|export|groupshared|precise|linear|centroid|nointerpolation|noperspective|sample|const|uniform|volatile|row_major|column_major|snorm|unorm|globallycoherent)\s+)*)([A-Za-z_]\w*(?:\s*<[^>]+>)?)\s+([A-Za-z_]\w*)(\s*\[[^\]]*\])?\s*(?::\s*([A-Za-z_]\w*(?:\([^)]*\))?))?\s*(?:=|;|,)/
  );
  if (!declMatch) return [];

  const leading = declMatch[1];
  const rawType = declMatch[2].replace(/\s+/g, "");
  const firstName = declMatch[3];
  const isArray = Boolean(declMatch[4]);
  const semantic = (declMatch[5] || "").trim();

  if (CONTROL_WORDS.has(rawType) || CONTROL_WORDS.has(firstName)) return [];
  // Reject function calls or assignments accidentally matched
  if (!trimmed.endsWith(";") && !trimmed.includes("=")) return [];
  // Reject `foo(a, b);` (handled because `(` is not followed by identifier, but guard anyway)
  const afterTypeIdx = leading.length + declMatch[2].length;
  const startChar = code.indexOf(firstName, afterTypeIdx);
  const semPart = semantic ? ` : ${semantic}` : "";
  const baseType = stripTypeTemplate(rawType);
  const templateArg = stripTypeTemplate(extractTemplateArg(rawType));
  const elementType = templateArg || (isArray ? baseType : "");

  const results = [
    {
      name: firstName,
      type: rawType,
      baseType,
      elementType,
      isArray,
      semantic,
      line: lineIdx,
      startChar: Math.max(0, startChar),
      endChar: Math.max(0, startChar) + firstName.length,
      signature: `${rawType} ${firstName}${isArray ? "[]" : ""}${semPart}`,
      scopeStartLine,
      scopeEndLine,
      uri,
    },
  ];

  // Handle simple comma-separated declarations without initializer: `float a, b, c;`
  const semiIdx = code.indexOf(";");
  const eqIdx = code.indexOf("=");
  const commaIdx = code.indexOf(",", startChar + firstName.length);
  if (commaIdx !== -1 && (eqIdx === -1 || commaIdx < eqIdx) && (semiIdx === -1 || commaIdx < semiIdx)) {
    const tail = code.slice(commaIdx + 1, semiIdx === -1 ? code.length : semiIdx);
    let searchFrom = commaIdx + 1;
    for (const seg of tail.split(",")) {
      const m = seg.match(/^\s*([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*(?::\s*([A-Za-z_]\w*))?/);
      if (m && !CONTROL_WORDS.has(m[1])) {
        const extraName = m[1];
        const extraSem = (m[2] || "").trim();
        const extraStart = code.indexOf(extraName, searchFrom);
        results.push({
          name: extraName,
          type: rawType,
          baseType: stripTypeTemplate(rawType),
          semantic: extraSem,
          line: lineIdx,
          startChar: Math.max(0, extraStart),
          endChar: Math.max(0, extraStart) + extraName.length,
          signature: `${rawType} ${extraName}${extraSem ? ` : ${extraSem}` : ""}`,
          scopeStartLine,
          scopeEndLine,
          uri,
        });
        searchFrom = Math.max(searchFrom, extraStart + extraName.length);
      }
    }
  }

  return results;
}

function tryMatchFunctionHeader(maskedLines, startLineIdx, maxLineIdx, uri) {
  const firstLine = maskedLines[startLineIdx];
  // Match optional leading attributes `[numthreads(8,8,1)]`, qualifiers, return type, name, and opening `(`
  const headMatch = firstLine.match(
    /^(\s*(?:\[[^\]]*\]\s*)*(?:(?:inline|static|extern|export|groupshared|precise|linear|centroid|nointerpolation|noperspective|const|snorm|unorm)\s+)*)([A-Za-z_]\w*(?:<[^>]+>)?)\s+([A-Za-z_]\w*)\s*\(/
  );
  if (!headMatch) return null;

  const prefix = headMatch[1];
  const retType = headMatch[2];
  const name = headMatch[3];
  if (CONTROL_WORDS.has(retType) || CONTROL_WORDS.has(name)) return null;
  if (prefix.includes("=")) return null;

  const openParenCol = headMatch[0].length - 1;
  let depth = 1;
  let endLine = startLineIdx;
  let closeParenCol = -1;
  const paramChunks = [];
  const limit = Math.min(maxLineIdx, startLineIdx + 24);

  for (let l = startLineIdx; l <= limit; l++) {
    const lineStr = maskedLines[l];
    const fromCol = l === startLineIdx ? openParenCol + 1 : 0;
    for (let c = fromCol; c < lineStr.length; c++) {
      const ch = lineStr[c];
      if (ch === "(") depth++;
      else if (ch === ")") {
        depth--;
        if (depth === 0) {
          endLine = l;
          closeParenCol = c;
          paramChunks.push(lineStr.slice(fromCol, c));
          break;
        }
      }
    }
    if (closeParenCol !== -1) break;
    paramChunks.push(lineStr.slice(fromCol));
  }

  if (closeParenCol === -1) return null;

  // Check trailing part after `)`: optional `: SEMANTIC`, then `{` or `;` (possibly on next non-empty line)
  let tail = maskedLines[endLine].slice(closeParenCol + 1);
  let headerEndLine = endLine;
  let hasBody = false;
  let bodyStartLine = -1;

  const trailingMatch = tail.match(/^\s*(?::\s*([A-Za-z_]\w*))?\s*(\{|;)?\s*$/);
  if (!trailingMatch) return null;

  let returnSemantic = trailingMatch[1] || "";
  let terminator = trailingMatch[2] || "";

  if (!terminator) {
    // Look ahead up to 3 lines for `{` or `: SEMANTIC` + `{` (Allman brace style)
    for (let l = endLine + 1; l <= Math.min(maxLineIdx, endLine + 3); l++) {
      const nextTrim = maskedLines[l].trim();
      if (!nextTrim) continue;
      if (nextTrim.startsWith("{")) {
        terminator = "{";
        headerEndLine = l;
        break;
      }
      const nextSem = nextTrim.match(/^:\s*([A-Za-z_]\w*)\s*(\{|;)?\s*$/);
      if (nextSem) {
        if (!returnSemantic) returnSemantic = nextSem[1];
        if (nextSem[2]) {
          terminator = nextSem[2];
          headerEndLine = l;
          break;
        }
        continue;
      }
      break;
    }
  }

  if (terminator !== "{" && terminator !== ";") return null;
  if (terminator === "{") {
    hasBody = true;
    bodyStartLine = headerEndLine;
  }

  const rawParams = paramChunks.join("\n");
  const normalizedParams = rawParams.replace(/\s+/g, " ").trim();
  const paramsList = parseParamsWithLocations(
    rawParams,
    startLineIdx,
    paramChunks,
    openParenCol + 1,
    uri
  );

  const nameStartChar = firstLine.indexOf(name, prefix.length + retType.length);
  const semSuffix = returnSemantic ? ` : ${returnSemantic}` : "";

  return {
    name,
    returnType: retType,
    returnSemantic,
    params: normalizedParams,
    paramsList,
    line: startLineIdx,
    headerEndLine,
    endLine: headerEndLine,
    startChar: Math.max(0, nameStartChar),
    endChar: Math.max(0, nameStartChar) + name.length,
    signature: `${retType} ${name}(${normalizedParams})${semSuffix}`,
    hasBody,
    bodyStartLine,
    uri,
  };
}

export function extractSymbolsFromText(uri, text) {
  const filePath = uriToPath(uri);
  const lines = text.split(/\r?\n/);
  const shaderLab = isShaderLabPath(filePath) ? parseShaderLab(lines) : null;
  const masked = shaderLab ? shaderLab.maskedLines : maskComments(lines);
  const codeOnly = maskCommentsAndStrings(lines);

  const functions = [];
  const structs = [];
  const cbuffers = [];
  const typedefs = [];
  const macros = [];
  const variables = [];
  const includes = [];
  const pragmas = [];
  const ppBlocks = [];
  const unclosedDirectives = [];
  const ppStack = [];

  // Map code lines to ShaderLab block index so brace depth resets cleanly per code block
  let prevBlockIdx = -1;
  let braceDepth = 0;
  let activeStruct = null; // { obj, openDepth, waitingForBrace }
  let activeCbuffer = null; // { obj, openDepth, waitingForBrace, isMacroStyle }
  let activeFunction = null; // { obj, openDepth }

  const getCodeBlockIdx = (lineIdx) => {
    if (!shaderLab) return 0;
    for (let i = 0; i < shaderLab.codeBlocks.length; i++) {
      const b = shaderLab.codeBlocks[i];
      if (lineIdx > b.startLine && lineIdx < b.endLine) return i;
    }
    return -1;
  };

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const code = masked[lineIdx];
    const cleanBraces = codeOnly[lineIdx];
    const blockIdx = getCodeBlockIdx(lineIdx);

    if (blockIdx !== prevBlockIdx) {
      // Entered or left an HLSL/CG block in ShaderLab: close open scopes cleanly
      if (activeStruct) {
        activeStruct.obj.endLine = Math.max(activeStruct.obj.line, lineIdx - 1);
        activeStruct = null;
      }
      if (activeCbuffer) {
        activeCbuffer.obj.endLine = Math.max(activeCbuffer.obj.line, lineIdx - 1);
        activeCbuffer = null;
      }
      if (activeFunction) {
        activeFunction.obj.endLine = Math.max(activeFunction.obj.line, lineIdx - 1);
        for (const v of variables) {
          if (v.scopeStartLine === activeFunction.obj.line && v.scopeEndLine === -1) {
            v.scopeEndLine = activeFunction.obj.endLine;
          }
        }
        activeFunction = null;
      }
      while (ppStack.length > 0) {
        const open = ppStack.pop();
        unclosedDirectives.push(open);
        ppBlocks.push({ ...open, endLine: Math.max(open.startLine, lineIdx - 1) });
      }
      braceDepth = 0;
      prevBlockIdx = blockIdx;
    }

    // Directives: match on `code` (comment-masked!) so commented directives are ignored
    // Supports both `#include "..."` and Unity `#include_with_pragmas "..."`
    const incMatch = code.match(/^\s*#\s*(?:include|include_with_pragmas)\s*([<"])([^>"]+)[>"]/);
    if (incMatch) {
      const target = incMatch[2];
      const startChar = code.indexOf(target);
      includes.push({
        target,
        line: lineIdx,
        startChar: Math.max(0, startChar),
        endChar: Math.max(0, startChar) + target.length,
        raw: code.trim(),
      });
      continue;
    }

    const defMatch = code.match(/^(\s*#\s*define\s+)([A-Za-z_]\w*)(\([^)]*\))?(.*)$/);
    if (defMatch) {
      const name = defMatch[2];
      const params = defMatch[3] || "";
      let bodyPart = (defMatch[4] || "").trim();
      let endLine = lineIdx;

      // Support backslash-continued multi-line macros
      let continuations = 0;
      while (bodyPart.endsWith("\\") && endLine + 1 < lines.length && continuations < 12) {
        bodyPart = bodyPart.slice(0, -1).trimEnd();
        endLine++;
        continuations++;
        const nextSeg = masked[endLine].trim();
        bodyPart = bodyPart ? `${bodyPart} ${nextSeg}` : nextSeg;
      }
      const body = bodyPart.replace(/\s+/g, " ").trim().slice(0, 140);
      const startChar = defMatch[1].length;
      macros.push({
        name,
        params,
        body,
        line: lineIdx,
        endLine,
        startChar,
        endChar: startChar + name.length,
        signature: `#define ${name}${params}${body ? " " + body : ""}`,
        uri,
      });
      lineIdx = endLine;
      continue;
    }

    const pragmaMatch = code.match(/^(\s*#\s*pragma\s+)(.+)$/);
    if (pragmaMatch) {
      const textPart = pragmaMatch[2].trim();
      const entryMatch = code.match(
        /^(\s*#\s*pragma\s+(?:vertex|fragment|geometry|hull|domain|kernel)\s+)([A-Za-z_]\w*)\b/
      );
      let entryKind = null;
      let entryName = null;
      let entryStartChar = -1;
      let entryEndChar = -1;
      if (entryMatch) {
        const kindWord = textPart.split(/\s+/)[0];
        if (PRAGMA_ENTRY_KINDS.has(kindWord)) {
          entryKind = kindWord;
          entryName = entryMatch[2];
          entryStartChar = entryMatch[1].length;
          entryEndChar = entryStartChar + entryName.length;
        }
      }
      pragmas.push({
        text: textPart,
        line: lineIdx,
        entryKind,
        entryName,
        entryStartChar,
        entryEndChar,
      });

      // Extract Unity #pragma multi_compile / shader_feature variant keywords
      const pragmaTokens = textPart.split(/\s+/);
      if (pragmaTokens.length >= 2 && PRAGMA_KEYWORD_DIRECTIVES.has(pragmaTokens[0])) {
        const directiveKind = pragmaTokens[0];
        let searchFrom = pragmaMatch[1].length + directiveKind.length;
        for (let t = 1; t < pragmaTokens.length; t++) {
          const kw = pragmaTokens[t];
          if (!kw || kw === "_" || !/^[A-Za-z_]\w*$/.test(kw)) continue;
          const kwStart = code.indexOf(kw, searchFrom);
          if (kwStart !== -1) {
            macros.push({
              name: kw,
              params: "",
              body: "",
              line: lineIdx,
              endLine: lineIdx,
              startChar: kwStart,
              endChar: kwStart + kw.length,
              signature: `#pragma ${directiveKind} ${kw}`,
              isShaderKeyword: true,
              uri,
            });
            searchFrom = kwStart + kw.length;
          }
        }
      }
      continue;
    }

    // Track preprocessor #if / #ifdef / #ifndef / #endif blocks
    const ppOpenMatch = code.match(/^\s*#\s*(if|ifdef|ifndef)\b(.*)$/);
    if (ppOpenMatch) {
      ppStack.push({
        kind: `#${ppOpenMatch[1]}`,
        condition: (ppOpenMatch[2] || "").trim(),
        startLine: lineIdx,
        startChar: code.indexOf("#"),
      });
      continue;
    }
    const ppEndMatch = code.match(/^\s*#\s*endif\b/);
    if (ppEndMatch) {
      if (ppStack.length > 0) {
        const open = ppStack.pop();
        ppBlocks.push({ ...open, endLine: lineIdx });
      }
      continue;
    }

    // Outside HLSL/CG code blocks in a .shader file: skip HLSL symbol extraction
    if (blockIdx === -1) continue;

    const trimmed = code.trim();
    const blockLimitLine = shaderLab
      ? shaderLab.codeBlocks[blockIdx].endLine - 1
      : lines.length - 1;

    // Handle Unity CBUFFER_START(Name) ... CBUFFER_END
    const cbStartMatch = code.match(/\bCBUFFER_START\s*\(\s*([A-Za-z_]\w*)\s*\)/);
    if (cbStartMatch && !activeStruct && !activeFunction) {
      const name = cbStartMatch[1];
      const startChar = code.indexOf(name, cbStartMatch.index + "CBUFFER_START".length);
      const cbObj = {
        name,
        line: lineIdx,
        endLine: lineIdx,
        startChar: Math.max(0, startChar),
        endChar: Math.max(0, startChar) + name.length,
        signature: `CBUFFER_START(${name})`,
        fields: [],
        uri,
      };
      cbuffers.push(cbObj);
      activeCbuffer = { obj: cbObj, openDepth: braceDepth, waitingForBrace: false, isMacroStyle: true };
      continue;
    }
    if (activeCbuffer?.isMacroStyle && /\bCBUFFER_END\b/.test(trimmed)) {
      activeCbuffer.obj.endLine = lineIdx;
      activeCbuffer = null;
      continue;
    }

    // Detect typedef / using type aliases: `typedef float3 Vec3;` or `using Vec3 = float3;`
    if (!activeStruct && !activeFunction) {
      const tdMatch = code.match(
        /^\s*typedef\s+(?:(?:const|row_major|column_major|precise|snorm|unorm)\s+)*([A-Za-z_]\w*(?:\s*<[^>]+>)?)\s+([A-Za-z_]\w*)\s*;/
      );
      if (tdMatch) {
        const targetType = tdMatch[1].replace(/\s+/g, "");
        const aliasName = tdMatch[2];
        const startChar = code.lastIndexOf(aliasName, code.indexOf(";"));
        typedefs.push({
          name: aliasName,
          targetType,
          baseTargetType: stripTypeTemplate(targetType),
          line: lineIdx,
          startChar: Math.max(0, startChar),
          endChar: Math.max(0, startChar) + aliasName.length,
          signature: `typedef ${targetType} ${aliasName};`,
          uri,
        });
        continue;
      }
      const usingMatch = code.match(
        /^\s*using\s+([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*(?:\s*<[^>]+>)?)\s*;/
      );
      if (usingMatch) {
        const aliasName = usingMatch[1];
        const targetType = usingMatch[2].replace(/\s+/g, "");
        const startChar = code.indexOf(aliasName, code.indexOf("using") + 5);
        typedefs.push({
          name: aliasName,
          targetType,
          baseTargetType: stripTypeTemplate(targetType),
          line: lineIdx,
          startChar: Math.max(0, startChar),
          endChar: Math.max(0, startChar) + aliasName.length,
          signature: `using ${aliasName} = ${targetType};`,
          uri,
        });
        continue;
      }
    }

    // Detect struct declaration
    if (!activeStruct && !activeFunction) {
      const structMatch = code.match(/^\s*struct\s+([A-Za-z_]\w*)\b/);
      if (structMatch && !/;\s*$/.test(trimmed)) {
        const name = structMatch[1];
        const startChar = code.indexOf(name, structMatch.index + "struct".length);
        const structObj = {
          name,
          line: lineIdx,
          endLine: lineIdx,
          startChar: Math.max(0, startChar),
          endChar: Math.max(0, startChar) + name.length,
          signature: `struct ${name}`,
          fields: [],
          uri,
        };
        structs.push(structObj);
        const hasOpenBrace = cleanBraces.includes("{");
        activeStruct = {
          obj: structObj,
          openDepth: braceDepth + 1,
          waitingForBrace: !hasOpenBrace,
        };
      }
    }

    // Detect cbuffer / tbuffer declaration
    if (!activeCbuffer && !activeStruct && !activeFunction) {
      const cbufMatch = code.match(/^\s*(cbuffer|tbuffer)\s+([A-Za-z_]\w*)\b/);
      if (cbufMatch && !/;\s*$/.test(trimmed)) {
        const kind = cbufMatch[1];
        const name = cbufMatch[2];
        const startChar = code.indexOf(name, cbufMatch.index + kind.length);
        const cbObj = {
          name,
          line: lineIdx,
          endLine: lineIdx,
          startChar: Math.max(0, startChar),
          endChar: Math.max(0, startChar) + name.length,
          signature: `${kind} ${name}`,
          fields: [],
          uri,
        };
        cbuffers.push(cbObj);
        const hasOpenBrace = cleanBraces.includes("{");
        activeCbuffer = {
          obj: cbObj,
          openDepth: braceDepth + 1,
          waitingForBrace: !hasOpenBrace,
          isMacroStyle: false,
        };
      }
    }

    // Parse fields inside active struct
    if (activeStruct && !activeStruct.waitingForBrace && braceDepth === activeStruct.openDepth) {
      const fieldDecls = parseVariableDeclarations(code, lineIdx, uri);
      for (const f of fieldDecls) {
        activeStruct.obj.fields.push({
          ...f,
          structName: activeStruct.obj.name,
        });
      }
    }

    // Parse fields inside active cbuffer (also exposed as global variables in HLSL!)
    if (
      activeCbuffer &&
      !activeCbuffer.waitingForBrace &&
      (activeCbuffer.isMacroStyle || braceDepth === activeCbuffer.openDepth)
    ) {
      const cbDecls = parseVariableDeclarations(code, lineIdx, uri, -1, -1);
      for (const f of cbDecls) {
        activeCbuffer.obj.fields.push({
          ...f,
          cbufferName: activeCbuffer.obj.name,
        });
        variables.push(f);
      }
    }

    // Top-level function or global variable (when outside struct/cbuffer/function)
    let matchedFn = null;
    if (!activeStruct && !activeCbuffer && !activeFunction && braceDepth === 0) {
      matchedFn = tryMatchFunctionHeader(masked, lineIdx, blockLimitLine, uri);
      if (matchedFn) {
        functions.push(matchedFn);
        if (matchedFn.hasBody) {
          // Expose function parameters as scoped local variables
          for (const param of matchedFn.paramsList) {
            variables.push({
              ...param,
              scopeStartLine: matchedFn.line,
              scopeEndLine: -1, // patched when function body closes
            });
          }
          // Count braces across the spanned header lines up to bodyStartLine
          for (let l = lineIdx; l <= matchedFn.bodyStartLine; l++) {
            for (const ch of codeOnly[l]) {
              if (ch === "{") braceDepth++;
              else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
            }
          }
          if (braceDepth > 0) {
            activeFunction = { obj: matchedFn, openDepth: 1 };
          } else {
            // Single-line function body `{ return ...; }`
            matchedFn.endLine = matchedFn.bodyStartLine;
            for (const v of variables) {
              if (v.scopeStartLine === matchedFn.line && v.scopeEndLine === -1) {
                v.scopeEndLine = matchedFn.endLine;
              }
            }
          }
          lineIdx = matchedFn.bodyStartLine;
          continue;
        } else {
          lineIdx = matchedFn.headerEndLine;
          continue;
        }
      } else {
        const globals = parseVariableDeclarations(code, lineIdx, uri, -1, -1);
        for (const g of globals) {
          variables.push(g);
        }
      }
    } else if (activeFunction && braceDepth >= activeFunction.openDepth) {
      // Local variable declarations inside function body
      const locals = parseVariableDeclarations(
        code,
        lineIdx,
        uri,
        activeFunction.obj.line,
        -1
      );
      for (const local of locals) {
        variables.push(local);
      }
    }

    // Update brace depth and close active blocks
    for (const ch of cleanBraces) {
      if (ch === "{") {
        braceDepth++;
        if (activeStruct?.waitingForBrace) {
          activeStruct.openDepth = braceDepth;
          activeStruct.waitingForBrace = false;
        }
        if (activeCbuffer && !activeCbuffer.isMacroStyle && activeCbuffer.waitingForBrace) {
          activeCbuffer.openDepth = braceDepth;
          activeCbuffer.waitingForBrace = false;
        }
      } else if (ch === "}") {
        braceDepth = Math.max(0, braceDepth - 1);
        if (activeStruct && !activeStruct.waitingForBrace && braceDepth < activeStruct.openDepth) {
          activeStruct.obj.endLine = lineIdx;
          activeStruct = null;
        }
        if (
          activeCbuffer &&
          !activeCbuffer.isMacroStyle &&
          !activeCbuffer.waitingForBrace &&
          braceDepth < activeCbuffer.openDepth
        ) {
          activeCbuffer.obj.endLine = lineIdx;
          activeCbuffer = null;
        }
        if (activeFunction && braceDepth < activeFunction.openDepth) {
          activeFunction.obj.endLine = lineIdx;
          for (const v of variables) {
            if (v.scopeStartLine === activeFunction.obj.line && v.scopeEndLine === -1) {
              v.scopeEndLine = lineIdx;
            }
          }
          activeFunction = null;
        }
      }
    }
  }

  // Finalize any still-open scopes at EOF
  const lastLine = Math.max(0, lines.length - 1);
  if (activeStruct) activeStruct.obj.endLine = lastLine;
  if (activeCbuffer) activeCbuffer.obj.endLine = lastLine;
  if (activeFunction) {
    activeFunction.obj.endLine = lastLine;
    for (const v of variables) {
      if (v.scopeStartLine === activeFunction.obj.line && v.scopeEndLine === -1) {
        v.scopeEndLine = lastLine;
      }
    }
  }
  while (ppStack.length > 0) {
    const open = ppStack.pop();
    unclosedDirectives.push(open);
    ppBlocks.push({ ...open, endLine: lastLine });
  }

  const properties = shaderLab
    ? shaderLab.properties.map((prop) => ({ ...prop, uri }))
    : [];

  return {
    uri,
    filePath,
    lines,
    maskedLines: masked,
    codeOnlyLines: codeOnly,
    shaderLab,
    functions,
    structs,
    cbuffers,
    typedefs,
    macros,
    variables,
    properties,
    includes,
    pragmas,
    ppBlocks,
    unclosedDirectives,
  };
}

export class SymbolStore {
  constructor(includeResolver, config = {}) {
    this.includeResolver = includeResolver;
    this.config = config;
    this.fileCache = new Map(); // absPath -> { mtimeMs, parsed, checkedAt }
    this.graphCache = new Map(); // uri -> { docs, generation, builtAt }
    this.generation = 0;
  }

  updateConfig(config) {
    this.config = { ...this.config, ...config };
    this.invalidate();
  }

  invalidate() {
    this.generation++;
    this.graphCache.clear();
  }

  getFileSymbols(filePath) {
    const abs = path.resolve(filePath);
    const now = Date.now();
    const cached = this.fileCache.get(abs);
    if (cached && now - cached.checkedAt < 1000) {
      return cached.parsed;
    }

    let stat;
    try {
      stat = fs.statSync(abs);
    } catch {
      this.fileCache.delete(abs);
      return null;
    }
    if (cached && cached.mtimeMs === stat.mtimeMs) {
      cached.checkedAt = now;
      return cached.parsed;
    }
    let text = "";
    try {
      text = fs.readFileSync(abs, "utf8");
    } catch {
      return null;
    }
    const parsed = extractSymbolsFromText(pathToUri(abs), text);
    this.fileCache.set(abs, { mtimeMs: stat.mtimeMs, parsed, checkedAt: now });
    return parsed;
  }

  collectIncludedSymbols(rootDoc, openDocsByPath = new Map()) {
    const now = Date.now();
    const cachedGraph = this.graphCache.get(rootDoc.uri);
    if (
      cachedGraph &&
      cachedGraph.generation === this.generation &&
      cachedGraph.rootDoc === rootDoc &&
      now - cachedGraph.builtAt < 1500
    ) {
      return cachedGraph.docs;
    }

    const maxDepth = Number.isFinite(this.config.maxIncludeDepth)
      ? this.config.maxIncludeDepth
      : 3;
    const maxFiles = Number.isFinite(this.config.maxIncludeFiles)
      ? this.config.maxIncludeFiles
      : 32;

    const visited = new Set([path.resolve(rootDoc.filePath).toLowerCase()]);
    const collected = [];
    const queue = [{ doc: rootDoc, depth: 0 }];

    while (queue.length > 0 && collected.length < maxFiles) {
      const { doc, depth } = queue.shift();
      if (depth >= maxDepth) continue;
      for (const inc of doc.includes) {
        const resolved = this.includeResolver.resolve(inc.target, doc.filePath);
        if (!resolved) continue;
        const key = path.resolve(resolved).toLowerCase();
        if (visited.has(key)) continue;
        visited.add(key);

        const openDoc = openDocsByPath.get(key);
        const included = openDoc || this.getFileSymbols(resolved);
        if (!included) continue;

        collected.push(included);
        if (collected.length >= maxFiles) break;
        queue.push({ doc: included, depth: depth + 1 });
      }
    }

    this.graphCache.set(rootDoc.uri, {
      docs: collected,
      rootDoc,
      generation: this.generation,
      builtAt: now,
    });
    return collected;
  }
}
