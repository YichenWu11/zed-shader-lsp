import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_PATH = path.resolve(__dirname, "..", "server", "index.mjs");
const UNITY_ROOT = path.resolve(__dirname, "fixtures", "unity");
const UE_ROOT = path.resolve(__dirname, "fixtures", "ue");

class LspTestClient {
  constructor(initOptions = {}) {
    this.initOptions = initOptions;
    this.nextId = 1;
    this.pending = new Map();
    this.diagnostics = new Map();
    this.buffer = Buffer.alloc(0);
    this.proc = spawn(process.execPath, [SERVER_PATH, "--stdio"], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.proc.stdout.on("data", (chunk) => this._onData(chunk));
  }

  _onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (true) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) break;
      const header = this.buffer.subarray(0, headerEnd).toString("ascii");
      const m = header.match(/Content-Length:\s*(\d+)/i);
      if (!m) {
        this.buffer = this.buffer.subarray(headerEnd + 4);
        continue;
      }
      const len = Number(m[1]);
      const total = headerEnd + 4 + len;
      if (this.buffer.length < total) break;
      const msg = JSON.parse(
        this.buffer.subarray(headerEnd + 4, total).toString("utf8")
      );
      this.buffer = this.buffer.subarray(total);

      if (msg.id !== undefined && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method === "textDocument/publishDiagnostics") {
        this.diagnostics.set(msg.params.uri, msg.params.diagnostics);
      }
    }
  }

  _send(payload) {
    const body = Buffer.from(
      JSON.stringify({ jsonrpc: "2.0", ...payload }),
      "utf8"
    );
    const header = Buffer.from(
      `Content-Length: ${body.length}\r\n\r\n`,
      "ascii"
    );
    this.proc.stdin.write(header);
    this.proc.stdin.write(body);
  }

  request(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this._send({ id, method, params });
    });
  }

  notify(method, params) {
    this._send({ method, params });
  }

  async waitForDiagnostics(uri, timeoutMs = 4000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (this.diagnostics.has(uri)) {
        return this.diagnostics.get(uri);
      }
      await new Promise((r) => setTimeout(r, 30));
    }
    return [];
  }

  async close() {
    await this.request("shutdown", null);
    this.notify("exit", null);
    await new Promise((resolve) => this.proc.once("exit", resolve));
  }
}

function posOf(text, needle, occurrence = 0) {
  let from = 0;
  let idx = -1;
  for (let i = 0; i <= occurrence; i++) {
    idx = text.indexOf(needle, from);
    if (idx === -1) throw new Error(`Needle not found: ${needle}`);
    from = idx + needle.length;
  }
  const before = text.slice(0, idx).split(/\r?\n/);
  return { line: before.length - 1, character: before[before.length - 1].length };
}

test("Unity ShaderLab + HLSL completion, hover, definition, and outline", async () => {
  const client = new LspTestClient();
  const shaderPath = path.join(UNITY_ROOT, "Assets", "Shaders", "SampleLit.shader");
  const shaderUri = pathToFileURL(shaderPath).href;
  const shaderText = fs.readFileSync(shaderPath, "utf8");

  try {
    const init = await client.request("initialize", {
      workspaceFolders: [{ uri: pathToFileURL(UNITY_ROOT).href, name: "unity" }],
    });
    assert.equal(init.capabilities.definitionProvider, true);
    client.notify("initialized", {});

    client.notify("textDocument/didOpen", {
      textDocument: {
        uri: shaderUri,
        languageId: "shaderlab",
        version: 1,
        text: shaderText,
      },
    });

    const diags = await client.waitForDiagnostics(shaderUri);
    assert.equal(diags.length, 0, "valid .shader should have no diagnostics");

    // Outline symbols
    const symbols = await client.request("textDocument/documentSymbol", {
      textDocument: { uri: shaderUri },
    });
    const symNames = new Set(symbols.map((s) => s.name));
    assert.ok(symNames.has('Shader "Custom/SampleLit"'));
    assert.ok(symNames.has('Pass "ForwardLit"'));
    assert.ok(symNames.has("_BaseColor"));
    assert.ok(symNames.has("Attributes"));
    assert.ok(symNames.has("frag"));

    // Completion inside HLSLPROGRAM: local ShaderLab prop + included function + builtin
    const callPos = posOf(shaderText, "ApplyToneSimple");
    const hlslItems = await client.request("textDocument/completion", {
      textDocument: { uri: shaderUri },
      position: { line: callPos.line, character: callPos.character + 5 },
    });
    assert.ok(hlslItems.some((item) => item.label === "ApplyToneSimple"));

    const propPos = posOf(shaderText, "_BaseColor", 1);
    const propItems = await client.request("textDocument/completion", {
      textDocument: { uri: shaderUri },
      position: { line: propPos.line, character: propPos.character + 4 },
    });
    assert.ok(propItems.some((item) => item.label === "_BaseColor"));

    // Completion inside ShaderLab outside HLSLPROGRAM
    const outsidePos = posOf(shaderText, "Cull Back");
    const slItems = await client.request("textDocument/completion", {
      textDocument: { uri: shaderUri },
      position: { line: outsidePos.line, character: outsidePos.character + 2 },
    });
    assert.ok(slItems.some((item) => item.label === "Cull"));

    // Completion after #pragma
    const pragmaPos = posOf(shaderText, "#pragma fragment");
    const pragmaItems = await client.request("textDocument/completion", {
      textDocument: { uri: shaderUri },
      position: { line: pragmaPos.line, character: pragmaPos.character + 12 },
    });
    assert.ok(pragmaItems.some((item) => item.label === "fragment"));

    // Hover on ShaderLab property inside HLSL block
    const rimUse = posOf(shaderText, "_RimPower", 1);
    const hover = await client.request("textDocument/hover", {
      textDocument: { uri: shaderUri },
      position: rimUse,
    });
    assert.ok(hover?.contents?.value?.includes("ShaderLab Property"));
    assert.ok(hover?.contents?.value?.includes("Rim Power"));

    // Definition on #include "Packages/com.unity.test-pkg/ShaderLibrary/Common.hlsl"
    const pkgIncPos = posOf(shaderText, "Packages/com.unity.test-pkg");
    const pkgIncDef = await client.request("textDocument/definition", {
      textDocument: { uri: shaderUri },
      position: { line: pkgIncPos.line, character: pkgIncPos.character + 3 },
    });
    assert.ok(pkgIncDef?.uri.endsWith("com.unity.test-pkg/ShaderLibrary/Common.hlsl"));

    // Definition on ApplyToneSimple -> Common.hlsl
    const fnDef = await client.request("textDocument/definition", {
      textDocument: { uri: shaderUri },
      position: { line: callPos.line, character: callPos.character + 2 },
    });
    assert.ok(fnDef?.uri.endsWith("Common.hlsl"));

    // Definition on ComputeRimLight -> CustomHelper.hlsl
    const helperPos = posOf(shaderText, "ComputeRimLight");
    const helperDef = await client.request("textDocument/definition", {
      textDocument: { uri: shaderUri },
      position: { line: helperPos.line, character: helperPos.character + 2 },
    });
    assert.ok(helperDef?.uri.endsWith("CustomHelper.hlsl"));

    // Definition on _BaseColor -> Properties line
    const propDef = await client.request("textDocument/definition", {
      textDocument: { uri: shaderUri },
      position: { line: propPos.line, character: propPos.character + 2 },
    });
    const propDecl = posOf(shaderText, "_BaseColor", 0);
    assert.equal(propDef?.uri, shaderUri);
    assert.equal(propDef?.range.start.line, propDecl.line);

    // Unclosed HLSLPROGRAM diagnostic
    client.diagnostics.delete(shaderUri);
    client.notify("textDocument/didChange", {
      textDocument: { uri: shaderUri, version: 2 },
      contentChanges: [
        { text: shaderText.replace("ENDHLSL", "") },
      ],
    });
    const badDiags = await client.waitForDiagnostics(shaderUri);
    assert.ok(badDiags.some((d) => d.message.includes("Unclosed HLSLPROGRAM")));
  } finally {
    await client.close();
  }
});

test("Unreal Engine .usf / .ush virtual include resolution and navigation", async () => {
  const client = new LspTestClient();
  const usfPath = path.join(UE_ROOT, "Engine", "Shaders", "Private", "CustomPass.usf");
  const usfUri = pathToFileURL(usfPath).href;
  const usfText = fs.readFileSync(usfPath, "utf8");

  try {
    await client.request("initialize", {
      workspaceFolders: [{ uri: pathToFileURL(UE_ROOT).href, name: "ue" }],
    });
    client.notify("initialized", {});

    client.notify("textDocument/didOpen", {
      textDocument: {
        uri: usfUri,
        languageId: "hlsl",
        version: 1,
        text: usfText,
      },
    });

    const diags = await client.waitForDiagnostics(usfUri);
    assert.equal(diags.length, 0, "UE .usf should stay free of false-positive errors by default");

    // #include "/Engine/Public/Platform.ush"
    const incPos = posOf(usfText, "/Engine/Public/Platform.ush");
    const incDef = await client.request("textDocument/definition", {
      textDocument: { uri: usfUri },
      position: { line: incPos.line, character: incPos.character + 5 },
    });
    assert.ok(incDef?.uri.endsWith("Engine/Shaders/Public/Platform.ush"));

    // EvalUnrealDiffuse -> Platform.ush
    const fnPos = posOf(usfText, "EvalUnrealDiffuse");
    const fnDef = await client.request("textDocument/definition", {
      textDocument: { uri: usfUri },
      position: { line: fnPos.line, character: fnPos.character + 2 },
    });
    assert.ok(fnDef?.uri.endsWith("Platform.ush"));

    // Completion picks up macro & function from Platform.ush
    const structPos = posOf(usfText, "FMaterialSample");
    const compItems = await client.request("textDocument/completion", {
      textDocument: { uri: usfUri },
      position: { line: structPos.line, character: structPos.character + 5 },
    });
    assert.ok(compItems.some((item) => item.label === "FMaterialSample"));
  } finally {
    await client.close();
  }
});

function findDxcExecutable() {
  if (process.env.DXC_PATH && fs.existsSync(process.env.DXC_PATH)) {
    return process.env.DXC_PATH;
  }
  const locator = process.platform === "win32" ? "where" : "which";
  const result = spawnSync(locator, ["dxc"], { encoding: "utf8" });
  if (result.status === 0 && result.stdout) {
    const first = result.stdout.split(/\r?\n/).find((line) => line.trim());
    if (first && fs.existsSync(first.trim())) return first.trim();
  }
  return null;
}

test("Optional DXC diagnostics report real HLSL errors when dxc is available", async () => {
  const dxcExe = findDxcExecutable();
  if (!dxcExe) {
    return;
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "shader-lsp-dxc-test-"));
  const hlslPath = path.join(tmpDir, "broken.hlsl");
  const hlslText = "float4 main() : SV_Target { return float4(unknownVar, 0, 0, 1); }\n";
  fs.writeFileSync(hlslPath, hlslText, "utf8");
  const hlslUri = pathToFileURL(hlslPath).href;

  const client = new LspTestClient({
    enableDxc: true,
    dxcPath: dxcExe,
    dxcProfile: "ps_6_0",
    dxcEntry: "main",
  });

  try {
    await client.request("initialize", {
      workspaceFolders: [{ uri: pathToFileURL(tmpDir).href, name: "tmp" }],
      initializationOptions: {
        enableDxc: true,
        dxcPath: dxcExe,
        dxcProfile: "ps_6_0",
        dxcEntry: "main",
      },
    });
    client.notify("initialized", {});
    client.notify("textDocument/didOpen", {
      textDocument: {
        uri: hlslUri,
        languageId: "hlsl",
        version: 1,
        text: hlslText,
      },
    });

    const diags = await client.waitForDiagnostics(hlslUri, 6000);
    assert.ok(diags.length > 0, "DXC should report undeclared identifier error");
    assert.ok(
      diags.some((d) => d.source === "dxc" && /undeclared|unknown/i.test(d.message)),
      `Expected DXC undeclared error, got: ${JSON.stringify(diags)}`
    );
  } finally {
    await client.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
