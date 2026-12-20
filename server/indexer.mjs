import fs from "node:fs";
import path from "node:path";
import { maskComments, parseShaderLab } from "./shaderlab.mjs";
import { pathToUri, uriToPath } from "./includes.mjs";

const CONTROL_WORDS = new Set([
  "if", "else", "for", "while", "do", "switch", "case", "return", "sizeof",
  "defined", "cbuffer", "tbuffer", "struct", "class", "Shader", "Properties",
  "SubShader", "Pass", "Tags", "LOD", "FallBack", "Fallback", "Stencil",
  "Blend", "BlendOp", "ZTest", "ZWrite", "Cull", "ColorMask", "Offset",
]);

export function isShaderLabPath(filePath) {
  return path.extname(filePath || "").toLowerCase() === ".shader";
}

export function extractSymbolsFromText(uri, text) {
  const filePath = uriToPath(uri);
  const lines = text.split(/\r?\n/);
  const shaderLab = isShaderLabPath(filePath) ? parseShaderLab(lines) : null;
  const masked = shaderLab ? shaderLab.maskedLines : maskComments(lines);

  const functions = [];
  const structs = [];
  const cbuffers = [];
  const macros = [];
  const includes = [];
  const pragmas = [];

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const raw = lines[lineIdx];
    const code = masked[lineIdx];

    // #include "..." or <...>
    const incMatch = raw.match(/^\s*#\s*include\s*([<"])([^>"]+)[>"]/);
    if (incMatch) {
      const target = incMatch[2];
      const startChar = raw.indexOf(target);
      includes.push({
        target,
        line: lineIdx,
        startChar: Math.max(0, startChar),
        endChar: Math.max(0, startChar) + target.length,
        raw: raw.trim(),
      });
      continue;
    }

    // #define NAME or #define NAME(args) body
    const defMatch = raw.match(/^\s*#\s*define\s+([A-Za-z_]\w*)(\([^)]*\))?(.*)$/);
    if (defMatch) {
      const name = defMatch[1];
      const params = defMatch[2] || "";
      const body = (defMatch[3] || "").trim().slice(0, 120);
      const startChar = raw.indexOf(name);
      macros.push({
        name,
        params,
        body,
        line: lineIdx,
        startChar: Math.max(0, startChar),
        endChar: Math.max(0, startChar) + name.length,
        signature: `#define ${name}${params}${body ? " " + body : ""}`,
        uri,
      });
      continue;
    }

    // #pragma ...
    const pragmaMatch = raw.match(/^\s*#\s*pragma\s+(.+)$/);
    if (pragmaMatch) {
      pragmas.push({
        text: pragmaMatch[1].trim(),
        line: lineIdx,
      });
      continue;
    }

    // If inside .shader, skip ShaderLab declarations for HLSL symbol extraction
    if (shaderLab) {
      const inCode = shaderLab.codeBlocks.some(
        (b) => lineIdx > b.startLine && lineIdx < b.endLine
      );
      if (!inCode) continue;
    }

    // struct Name
    const structMatch = code.match(/\bstruct\s+([A-Za-z_]\w*)\b/);
    if (structMatch) {
      const name = structMatch[1];
      const startChar = code.indexOf(name, structMatch.index);
      structs.push({
        name,
        line: lineIdx,
        startChar: Math.max(0, startChar),
        endChar: Math.max(0, startChar) + name.length,
        signature: `struct ${name}`,
        uri,
      });
      continue;
    }

    // cbuffer / tbuffer Name
    const cbufMatch = code.match(/\b(cbuffer|tbuffer)\s+([A-Za-z_]\w*)\b/);
    if (cbufMatch) {
      const kind = cbufMatch[1];
      const name = cbufMatch[2];
      const startChar = code.indexOf(name, cbufMatch.index);
      cbuffers.push({
        name,
        line: lineIdx,
        startChar: Math.max(0, startChar),
        endChar: Math.max(0, startChar) + name.length,
        signature: `${kind} ${name}`,
        uri,
      });
      continue;
    }

    // Single-line function declaration/definition: [qualifiers] RetType FuncName(args)
    const fnMatch = code.match(
      /^\s*(?:(?:inline|static|extern|export|groupshared|precise|linear|centroid|const)\s+)*([A-Za-z_]\w*(?:<[^>]+>)?)\s+([A-Za-z_]\w*)\s*\(([^;{}]*)\)\s*(?::\s*[A-Za-z_]\w*)?\s*(\{|;|$)/
    );
    if (fnMatch) {
      const retType = fnMatch[1];
      const name = fnMatch[2];
      const params = fnMatch[3].trim();
      if (!CONTROL_WORDS.has(retType) && !CONTROL_WORDS.has(name)) {
        // Avoid matching variable calls like `return foo(x);` or `x = foo(y);`
        if (retType !== "return" && !code.slice(0, fnMatch.index).includes("=")) {
          const startChar = code.indexOf(name, fnMatch.index + retType.length);
          functions.push({
            name,
            returnType: retType,
            params,
            line: lineIdx,
            startChar: Math.max(0, startChar),
            endChar: Math.max(0, startChar) + name.length,
            signature: `${retType} ${name}(${params})`,
            uri,
          });
        }
      }
    }
  }

  const properties = shaderLab
    ? shaderLab.properties.map((prop) => ({ ...prop, uri }))
    : [];

  return {
    uri,
    filePath,
    lines,
    shaderLab,
    functions,
    structs,
    cbuffers,
    macros,
    properties,
    includes,
    pragmas,
  };
}

export class SymbolStore {
  constructor(includeResolver, config = {}) {
    this.includeResolver = includeResolver;
    this.config = config;
    this.fileCache = new Map(); // filePath -> { mtimeMs, parsed }
  }

  updateConfig(config) {
    this.config = { ...this.config, ...config };
  }

  getFileSymbols(filePath) {
    const abs = path.resolve(filePath);
    let stat;
    try {
      stat = fs.statSync(abs);
    } catch {
      this.fileCache.delete(abs);
      return null;
    }
    const cached = this.fileCache.get(abs);
    if (cached && cached.mtimeMs === stat.mtimeMs) {
      return cached.parsed;
    }
    let text = "";
    try {
      text = fs.readFileSync(abs, "utf8");
    } catch {
      return null;
    }
    const parsed = extractSymbolsFromText(pathToUri(abs), text);
    this.fileCache.set(abs, { mtimeMs: stat.mtimeMs, parsed });
    return parsed;
  }

  collectIncludedSymbols(rootDoc, openDocsByPath = new Map()) {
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

    return collected;
  }
}
