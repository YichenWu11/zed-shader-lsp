#!/usr/bin/env node
import path from "node:path";
import {
  getCodeActions,
  getCompletions,
  getDefinition,
  getDocumentHighlights,
  getDocumentSymbols,
  getFoldingRanges,
  getHover,
  getInlayHints,
  getReferences,
  getRenameEdits,
  getSemanticTokens,
  getSignatureHelp,
  prepareRename,
  SEMANTIC_TOKEN_MODIFIERS,
  SEMANTIC_TOKEN_TYPES,
} from "./analyzer.mjs";
import { cancelDiagnostics, computeDiagnostics } from "./diagnostics.mjs";
import { IncludeResolver, uriToPath } from "./includes.mjs";
import { extractSymbolsFromText, SymbolStore } from "./indexer.mjs";
import { WorkspaceIndex } from "./workspace.mjs";

const includeResolver = new IncludeResolver();
const symbolStore = new SymbolStore(includeResolver);
const workspaceIndex = new WorkspaceIndex(symbolStore);
const openDocs = new Map(); // uri -> { uri, text, doc }
const openDocsByPath = new Map(); // lower abs path -> doc
const diagTimers = new Map();

let config = {
  includeDirs: [],
  unityProjectRoot: null,
  unityEditorPath: null,
  unityCGIncludesDir: null,
  unrealEngineRoot: null,
  maxIncludeDepth: 3,
  maxIncludeFiles: 32,
  maxWorkspaceFiles: 500,
  inlayHints: true,
  parameterInlayHints: true,
  semanticTokens: true,
  reportMissingIncludes: false,
  enableDxc: false,
  autoDownloadDxc: true,
  dxcPath: "auto",
  dxcArgs: [],
  debug: false,
};

let shuttingDown = false;

function log(...args) {
  if (config.debug) {
    process.stderr.write(`[zed-shader-lsp] ${args.join(" ")}\n`);
  }
}

function sendMessage(payload) {
  const json = JSON.stringify({ jsonrpc: "2.0", ...payload });
  const body = Buffer.from(json, "utf8");
  const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii");
  process.stdout.write(header);
  process.stdout.write(body);
}

function sendResult(id, result) {
  sendMessage({ id, result });
}

function sendError(id, code, message) {
  sendMessage({ id, error: { code, message } });
}

function sendNotification(method, params) {
  sendMessage({ method, params });
}

function applyConfig(raw) {
  if (!raw || typeof raw !== "object") return;
  const section =
    raw["zed-shader-lsp"] && typeof raw["zed-shader-lsp"] === "object"
      ? raw["zed-shader-lsp"]
      : raw;
  config = { ...config, ...section };
  includeResolver.updateConfig(config);
  symbolStore.updateConfig(config);
  workspaceIndex.updateConfig(config);
}

function applyIncrementalChanges(text, changes) {
  let result = text;
  for (const change of changes) {
    if (!change.range) {
      result = change.text;
      continue;
    }
    const lineOffsets = [0];
    for (let i = 0; i < result.length; i++) {
      if (result[i] === "\n") lineOffsets.push(i + 1);
    }
    const toOffset = (pos) => {
      const base = lineOffsets[pos.line] ?? result.length;
      return Math.min(result.length, base + pos.character);
    };
    const start = toOffset(change.range.start);
    const end = toOffset(change.range.end);
    result = result.slice(0, start) + change.text + result.slice(end);
  }
  return result;
}

function updateDocument(uri, text) {
  const doc = extractSymbolsFromText(uri, text);
  const pathKey = path.resolve(uriToPath(uri)).toLowerCase();
  openDocs.set(uri, { uri, text, doc });
  openDocsByPath.set(pathKey, doc);
  symbolStore.invalidate();
  scheduleDiagnostics(uri);
}

function scheduleDiagnostics(uri, immediate = false) {
  const prev = diagTimers.get(uri);
  if (prev) clearTimeout(prev);
  const run = async () => {
    diagTimers.delete(uri);
    const entry = openDocs.get(uri);
    if (!entry) return;
    const diagnostics = await computeDiagnostics(
      entry.doc,
      entry.text,
      includeResolver,
      config
    );
    if (diagnostics !== null && openDocs.get(uri) === entry) {
      sendNotification("textDocument/publishDiagnostics", { uri, diagnostics });
    }
  };
  if (immediate) {
    void run();
  } else {
    diagTimers.set(uri, setTimeout(() => void run(), 120));
  }
}

function handleMessage(msg) {
  const { id, method, params } = msg;

  if (method === "initialize") {
    const roots = [];
    if (Array.isArray(params?.workspaceFolders)) {
      for (const folder of params.workspaceFolders) {
        if (folder?.uri) roots.push(uriToPath(folder.uri));
      }
    } else if (params?.rootUri) {
      roots.push(uriToPath(params.rootUri));
    } else if (params?.rootPath) {
      roots.push(params.rootPath);
    }
    includeResolver.setWorkspaceRoots(roots);
    workspaceIndex.setRoots(roots);
    applyConfig(params?.initializationOptions);
    log("initialized roots:", roots.join(", "));

    sendResult(id, {
      capabilities: {
        textDocumentSync: 2, // Incremental
        completionProvider: {
          triggerCharacters: [".", "/", "\\", '"', "#", "_"],
        },
        signatureHelpProvider: {
          triggerCharacters: ["(", ","],
        },
        hoverProvider: true,
        definitionProvider: true,
        documentHighlightProvider: true,
        referencesProvider: true,
        renameProvider: {
          prepareProvider: true,
        },
        documentSymbolProvider: true,
        workspaceSymbolProvider: true,
        foldingRangeProvider: true,
        codeActionProvider: true,
        inlayHintProvider: true,
        semanticTokensProvider: {
          legend: {
            tokenTypes: SEMANTIC_TOKEN_TYPES,
            tokenModifiers: SEMANTIC_TOKEN_MODIFIERS,
          },
          full: true,
        },
      },
      serverInfo: {
        name: "zed-shader-lsp",
        version: "0.5.0",
      },
    });
    return;
  }

  if (method === "initialized") {
    return;
  }

  if (method === "shutdown") {
    shuttingDown = true;
    sendResult(id, null);
    return;
  }

  if (method === "exit") {
    process.exit(shuttingDown ? 0 : 1);
  }

  if (method === "workspace/didChangeConfiguration") {
    applyConfig(params?.settings);
    for (const uri of openDocs.keys()) {
      scheduleDiagnostics(uri);
    }
    return;
  }

  if (method === "textDocument/didOpen") {
    const td = params?.textDocument;
    if (td?.uri && typeof td.text === "string") {
      updateDocument(td.uri, td.text);
      scheduleDiagnostics(td.uri, true);
    }
    return;
  }

  if (method === "textDocument/didChange") {
    const uri = params?.textDocument?.uri;
    const entry = uri ? openDocs.get(uri) : null;
    if (entry && Array.isArray(params?.contentChanges)) {
      const nextText = applyIncrementalChanges(entry.text, params.contentChanges);
      updateDocument(uri, nextText);
    }
    return;
  }

  if (method === "textDocument/didClose") {
    const uri = params?.textDocument?.uri;
    if (uri) {
      const entry = openDocs.get(uri);
      if (entry) {
        openDocsByPath.delete(path.resolve(entry.doc.filePath).toLowerCase());
      }
      openDocs.delete(uri);
      symbolStore.invalidate();
      const timer = diagTimers.get(uri);
      if (timer) clearTimeout(timer);
      diagTimers.delete(uri);
      cancelDiagnostics(uri);
      sendNotification("textDocument/publishDiagnostics", { uri, diagnostics: [] });
    }
    return;
  }

  if (method === "textDocument/completion") {
    const entry = openDocs.get(params?.textDocument?.uri);
    if (!entry) {
      sendResult(id, []);
      return;
    }
    const items = getCompletions(
      entry.doc,
      params.position,
      includeResolver,
      symbolStore,
      openDocsByPath,
      workspaceIndex
    );
    sendResult(id, items);
    return;
  }

  if (method === "textDocument/hover") {
    const entry = openDocs.get(params?.textDocument?.uri);
    if (!entry) {
      sendResult(id, null);
      return;
    }
    const hover = getHover(
      entry.doc,
      params.position,
      includeResolver,
      symbolStore,
      openDocsByPath,
      workspaceIndex
    );
    sendResult(id, hover);
    return;
  }

  if (method === "textDocument/definition") {
    const entry = openDocs.get(params?.textDocument?.uri);
    if (!entry) {
      sendResult(id, null);
      return;
    }
    const def = getDefinition(
      entry.doc,
      params.position,
      includeResolver,
      symbolStore,
      openDocsByPath,
      workspaceIndex
    );
    sendResult(id, def);
    return;
  }

  if (method === "textDocument/documentSymbol") {
    const entry = openDocs.get(params?.textDocument?.uri);
    if (!entry) {
      sendResult(id, []);
      return;
    }
    sendResult(id, getDocumentSymbols(entry.doc));
    return;
  }

  if (method === "workspace/symbol") {
    const query = typeof params?.query === "string" ? params.query : "";
    sendResult(id, workspaceIndex.searchSymbols(query, openDocsByPath));
    return;
  }

  if (method === "textDocument/foldingRange") {
    const entry = openDocs.get(params?.textDocument?.uri);
    if (!entry) {
      sendResult(id, []);
      return;
    }
    sendResult(id, getFoldingRanges(entry.doc));
    return;
  }

  if (method === "textDocument/codeAction") {
    const entry = openDocs.get(params?.textDocument?.uri);
    if (!entry) {
      sendResult(id, []);
      return;
    }
    sendResult(id, getCodeActions(entry.doc, params?.range, params?.context));
    return;
  }

  if (method === "textDocument/inlayHint") {
    const entry = openDocs.get(params?.textDocument?.uri);
    if (!entry) {
      sendResult(id, []);
      return;
    }
    sendResult(
      id,
      getInlayHints(entry.doc, params?.range, symbolStore, openDocsByPath, config)
    );
    return;
  }

  if (method === "textDocument/semanticTokens/full") {
    const entry = openDocs.get(params?.textDocument?.uri);
    if (!entry) {
      sendResult(id, { data: [] });
      return;
    }
    sendResult(
      id,
      getSemanticTokens(entry.doc, symbolStore, openDocsByPath, config)
    );
    return;
  }

  if (method === "textDocument/signatureHelp") {
    const entry = openDocs.get(params?.textDocument?.uri);
    if (!entry) {
      sendResult(id, null);
      return;
    }
    sendResult(
      id,
      getSignatureHelp(entry.doc, params.position, symbolStore, openDocsByPath)
    );
    return;
  }

  if (method === "textDocument/documentHighlight") {
    const entry = openDocs.get(params?.textDocument?.uri);
    if (!entry) {
      sendResult(id, []);
      return;
    }
    sendResult(id, getDocumentHighlights(entry.doc, params.position));
    return;
  }

  if (method === "textDocument/references") {
    const entry = openDocs.get(params?.textDocument?.uri);
    if (!entry) {
      sendResult(id, []);
      return;
    }
    sendResult(
      id,
      getReferences(
        entry.doc,
        params.position,
        params.context,
        symbolStore,
        openDocsByPath,
        workspaceIndex
      )
    );
    return;
  }

  if (method === "textDocument/prepareRename") {
    const entry = openDocs.get(params?.textDocument?.uri);
    if (!entry) {
      sendResult(id, null);
      return;
    }
    sendResult(
      id,
      prepareRename(entry.doc, params.position, symbolStore, openDocsByPath)
    );
    return;
  }

  if (method === "textDocument/rename") {
    const entry = openDocs.get(params?.textDocument?.uri);
    if (!entry) {
      sendResult(id, null);
      return;
    }
    sendResult(
      id,
      getRenameEdits(
        entry.doc,
        params.position,
        params.newName,
        symbolStore,
        openDocsByPath
      )
    );
    return;
  }

  if (id !== undefined) {
    sendError(id, -32601, `Method not found: ${method}`);
  }
}

// Binary-safe Content-Length JSON-RPC reader
let buffer = Buffer.alloc(0);

process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  while (true) {
    const headerEnd = buffer.indexOf("\r\n\r\n");
    if (headerEnd === -1) break;
    const headerText = buffer.subarray(0, headerEnd).toString("ascii");
    const match = headerText.match(/Content-Length:\s*(\d+)/i);
    if (!match) {
      buffer = buffer.subarray(headerEnd + 4);
      continue;
    }
    const contentLength = Number(match[1]);
    const totalLength = headerEnd + 4 + contentLength;
    if (buffer.length < totalLength) break;

    const payloadBytes = buffer.subarray(headerEnd + 4, totalLength);
    buffer = buffer.subarray(totalLength);

    try {
      const msg = JSON.parse(payloadBytes.toString("utf8"));
      handleMessage(msg);
    } catch (err) {
      log("Failed to parse JSON-RPC message:", err.message);
    }
  }
});

process.stdin.on("end", () => {
  process.exit(0);
});
