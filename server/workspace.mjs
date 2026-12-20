import fs from "node:fs";
import path from "node:path";
import { SymbolKind } from "./builtins.mjs";

const SHADER_EXTS = new Set([
  ".hlsl",
  ".hlsli",
  ".cginc",
  ".hlslinc",
  ".compute",
  ".shader",
  ".usf",
  ".ush",
]);

const IGNORED_DIRS = new Set([
  ".git",
  ".hg",
  ".svn",
  ".zed",
  ".vscode",
  ".idea",
  "node_modules",
  "target",
  "temp",
  "obj",
  "logs",
  "build",
  "builds",
  "usersettings",
  "library",
  "intermediate",
  "binaries",
  "saved",
  "deriveddatacache",
  "content",
]);

const MAX_FILE_BYTES = 512 * 1024;
const FILE_LIST_TTL_MS = 10_000;

function makeRange(line, startChar, endChar) {
  return {
    start: { line: Math.max(0, line), character: Math.max(0, startChar) },
    end: { line: Math.max(0, line), character: Math.max(startChar, endChar) },
  };
}

function scoreMatch(name, queryLower) {
  if (!queryLower) return 1;
  const lower = name.toLowerCase();
  if (lower === queryLower) return 100;
  if (lower.startsWith(queryLower)) return 80;
  const idx = lower.indexOf(queryLower);
  if (idx !== -1) return 60 - Math.min(idx, 30);

  // Simple subsequence match (e.g. `ufp` matches `UniversalFragmentPBR`)
  let qi = 0;
  for (let i = 0; i < lower.length && qi < queryLower.length; i++) {
    if (lower[i] === queryLower[qi]) qi++;
  }
  return qi === queryLower.length ? 20 : 0;
}

export class WorkspaceIndex {
  constructor(symbolStore, config = {}) {
    this.symbolStore = symbolStore;
    this.config = config;
    this.roots = [];
    this.cachedFiles = [];
    this.lastScanAt = 0;
  }

  setRoots(roots) {
    this.roots = (roots || []).filter(Boolean).map((r) => path.resolve(r));
    this.lastScanAt = 0;
  }

  updateConfig(config) {
    this.config = { ...this.config, ...config };
    this.lastScanAt = 0;
  }

  getShaderFiles() {
    const now = Date.now();
    if (this.cachedFiles.length > 0 && now - this.lastScanAt < FILE_LIST_TTL_MS) {
      return this.cachedFiles;
    }

    const maxFiles = Number.isFinite(this.config.maxWorkspaceFiles)
      ? Math.max(0, this.config.maxWorkspaceFiles)
      : 500;
    if (maxFiles === 0 || this.roots.length === 0) {
      this.cachedFiles = [];
      this.lastScanAt = now;
      return this.cachedFiles;
    }

    const files = [];
    const seenDirs = new Set();
    const queue = [];

    for (const root of this.roots) {
      queue.push({ dir: root, depth: 0 });
    }

    const maxDepth = 10;
    while (queue.length > 0 && files.length < maxFiles) {
      const { dir, depth } = queue.shift();
      if (depth > maxDepth) continue;
      const dirKey = path.resolve(dir).toLowerCase();
      if (seenDirs.has(dirKey)) continue;
      seenDirs.add(dirKey);

      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const entry of entries) {
        if (files.length >= maxFiles) break;
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (IGNORED_DIRS.has(entry.name.toLowerCase())) continue;
          queue.push({ dir: fullPath, depth: depth + 1 });
        } else if (entry.isFile()) {
          const ext = path.extname(entry.name).toLowerCase();
          if (!SHADER_EXTS.has(ext)) continue;
          try {
            const stat = fs.statSync(fullPath);
            if (stat.size <= MAX_FILE_BYTES) {
              files.push(fullPath);
            }
          } catch {
            // skip unreadable files
          }
        }
      }
    }

    this.cachedFiles = files;
    this.lastScanAt = now;
    return files;
  }

  getAllDocs(openDocsByPath = new Map()) {
    const docs = [];
    const seen = new Set();

    for (const [key, openDoc] of openDocsByPath.entries()) {
      seen.add(key);
      docs.push(openDoc);
    }

    for (const filePath of this.getShaderFiles()) {
      const key = path.resolve(filePath).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const parsed = this.symbolStore.getFileSymbols(filePath);
      if (parsed) docs.push(parsed);
    }

    return docs;
  }

  searchSymbols(query, openDocsByPath = new Map(), limit = 100) {
    const queryLower = (query || "").trim().toLowerCase();
    const docs = this.getAllDocs(openDocsByPath);
    const ranked = [];

    const consider = (name, kind, uri, line, startChar, endChar, containerName) => {
      const score = scoreMatch(name, queryLower);
      if (score <= 0) return;
      ranked.push({
        score,
        item: {
          name,
          kind,
          containerName,
          location: {
            uri,
            range: makeRange(line, startChar, endChar),
          },
        },
      });
    };

    for (const doc of docs) {
      const fileLabel = path.basename(doc.filePath || "");
      if (doc.shaderLab) {
        for (const sec of doc.shaderLab.sections || []) {
          if (sec.kind === "Shader") {
            consider(sec.name, SymbolKind.Class, doc.uri, sec.startLine, 0, sec.name.length, fileLabel);
          }
        }
      }
      for (const fn of doc.functions || []) {
        consider(fn.name, SymbolKind.Function, doc.uri, fn.line, fn.startChar, fn.endChar, fileLabel);
      }
      for (const st of doc.structs || []) {
        consider(st.name, SymbolKind.Struct, doc.uri, st.line, st.startChar, st.endChar, fileLabel);
      }
      for (const td of doc.typedefs || []) {
        consider(td.name, SymbolKind.Class, doc.uri, td.line, td.startChar, td.endChar, fileLabel);
      }
      for (const cb of doc.cbuffers || []) {
        consider(cb.name, SymbolKind.Module, doc.uri, cb.line, cb.startChar, cb.endChar, fileLabel);
      }
      for (const mac of doc.macros || []) {
        consider(mac.name, SymbolKind.Constant, doc.uri, mac.line, mac.startChar, mac.endChar, fileLabel);
      }
    }

    ranked.sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name));
    return ranked.slice(0, limit).map((r) => r.item);
  }

  findDefinitionsByName(name, openDocsByPath = new Map(), limit = 10) {
    if (!name) return [];
    const docs = this.getAllDocs(openDocsByPath);
    const matches = [];
    for (const doc of docs) {
      for (const [kind, list] of [
        ["function", doc.functions || []],
        ["struct", doc.structs || []],
        ["typedef", doc.typedefs || []],
        ["cbuffer", doc.cbuffers || []],
        ["macro", doc.macros || []],
        ["property", doc.properties || []],
      ]) {
        for (const sym of list) {
          if (sym.name === name) {
            matches.push({ sym, src: doc, kind });
            if (matches.length >= limit) return matches;
          }
        }
      }
    }
    return matches;
  }
}
