import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { detectDxcTarget, resolveDxcPath } from "../server/diagnostics.mjs";
import { extractSymbolsFromText } from "../server/indexer.mjs";
import { SEMANTIC_TOKEN_TYPES } from "../server/analyzer.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const SERVER_PATH = path.resolve(REPO_ROOT, "server", "index.mjs");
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

function flattenSymbols(symbols, out = []) {
  for (const sym of symbols || []) {
    out.push(sym);
    if (Array.isArray(sym.children)) {
      flattenSymbols(sym.children, out);
    }
  }
  return out;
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

    // Hierarchical outline symbols
    const symbols = await client.request("textDocument/documentSymbol", {
      textDocument: { uri: shaderUri },
    });
    assert.equal(symbols.length, 1, "Shader should be the root document symbol");
    assert.equal(symbols[0].name, 'Shader "Custom/SampleLit"');
    const allSyms = flattenSymbols(symbols);
    const symNames = new Set(allSyms.map((s) => s.name));
    assert.ok(symNames.has("Properties"));
    assert.ok(symNames.has('Pass "ForwardLit"'));
    assert.ok(symNames.has("_BaseColor"));
    assert.ok(symNames.has("Attributes"));
    assert.ok(symNames.has("positionOS"), "struct fields should appear as symbol children");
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

    // Definition on #pragma fragment frag -> frag function
    const pragmaFragPos = posOf(shaderText, "#pragma fragment frag");
    const pragmaDef = await client.request("textDocument/definition", {
      textDocument: { uri: shaderUri },
      position: { line: pragmaFragPos.line, character: pragmaFragPos.character + 18 },
    });
    const fragDecl = posOf(shaderText, "half4 frag(");
    assert.equal(pragmaDef?.uri, shaderUri);
    assert.equal(pragmaDef?.range.start.line, fragDecl.line);

    // Member access completion (`IN.` inside vert -> Attributes fields)
    const inDotPos = posOf(shaderText, "IN.positionOS");
    const memberItems = await client.request("textDocument/completion", {
      textDocument: { uri: shaderUri },
      position: { line: inDotPos.line, character: inDotPos.character + 3 },
    });
    assert.ok(memberItems.some((item) => item.label === "positionOS"));
    assert.ok(memberItems.some((item) => item.label === "normalOS"));

    // Member access hover & definition (`IN.normalWS` inside frag -> Varyings.normalWS)
    const normalWsUse = posOf(shaderText, "IN.normalWS");
    const fieldHover = await client.request("textDocument/hover", {
      textDocument: { uri: shaderUri },
      position: { line: normalWsUse.line, character: normalWsUse.character + 5 },
    });
    assert.ok(fieldHover?.contents?.value?.includes("struct Varyings"));
    assert.ok(fieldHover?.contents?.value?.includes("TEXCOORD0"));

    const fieldDef = await client.request("textDocument/definition", {
      textDocument: { uri: shaderUri },
      position: { line: normalWsUse.line, character: normalWsUse.character + 5 },
    });
    const normalWsDecl = posOf(shaderText, "float3 normalWS");
    assert.equal(fieldDef?.uri, shaderUri);
    assert.equal(fieldDef?.range.start.line, normalWsDecl.line);

    // ShaderLab render state value completion (`Cull Back`)
    const cullPos = posOf(shaderText, "Cull Back");
    const cullVals = await client.request("textDocument/completion", {
      textDocument: { uri: shaderUri },
      position: { line: cullPos.line, character: cullPos.character + 6 },
    });
    assert.ok(cullVals.some((item) => item.label === "Back"));

    // Include path completion for `Packages/`
    const pkgLinePos = posOf(shaderText, '#include "Packages/com.unity.test-pkg');
    const pkgItems = await client.request("textDocument/completion", {
      textDocument: { uri: shaderUri },
      position: { line: pkgLinePos.line, character: pkgLinePos.character + '#include "Packages/'.length },
    });
    assert.ok(pkgItems.some((item) => item.label === "com.unity.test-pkg/"));

    // Signature help inside ComputeRimLight(IN.normalWS, float3(0, 0, 1), _RimPower)
    const rimCallArg2 = posOf(shaderText, "_RimPower", 1);
    const sigHelp = await client.request("textDocument/signatureHelp", {
      textDocument: { uri: shaderUri },
      position: { line: rimCallArg2.line, character: rimCallArg2.character + 1 },
    });
    assert.ok(sigHelp?.signatures?.length > 0);
    assert.ok(sigHelp.signatures[0].label.includes("ComputeRimLight"));
    assert.equal(sigHelp.activeParameter, 2);

    // Scoped references & rename: `IN` in vert stays scoped to vert, does not touch frag
    const vertInUse = posOf(shaderText, "IN.positionOS");
    const vertInRefs = await client.request("textDocument/references", {
      textDocument: { uri: shaderUri },
      position: { line: vertInUse.line, character: vertInUse.character + 1 },
      context: { includeDeclaration: true },
    });
    assert.ok(vertInRefs.length >= 3);
    assert.ok(
      vertInRefs.every((loc) => loc.range.start.line <= fragDecl.line - 1),
      "Local parameter references should stay inside enclosing function"
    );

    // Document highlight on _RimPower
    const highlights = await client.request("textDocument/documentHighlight", {
      textDocument: { uri: shaderUri },
      position: rimUse,
    });
    assert.equal(highlights.length, 2);

    // PrepareRename rejects HLSL builtin type, accepts user symbol
    const builtinFloat3 = posOf(shaderText, "float3 rim");
    const rejectPrep = await client.request("textDocument/prepareRename", {
      textDocument: { uri: shaderUri },
      position: { line: builtinFloat3.line, character: builtinFloat3.character + 2 },
    });
    assert.equal(rejectPrep, null);

    const renameEdit = await client.request("textDocument/rename", {
      textDocument: { uri: shaderUri },
      position: rimUse,
      newName: "_FresnelPower",
    });
    assert.equal(renameEdit?.changes?.[shaderUri]?.length, 2);
    assert.equal(renameEdit.changes[shaderUri][0].newText, "_FresnelPower");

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

test("Every server/*.mjs and server/package.json is embedded in src/lib.rs", () => {
  const libRs = fs.readFileSync(path.join(REPO_ROOT, "src", "lib.rs"), "utf8");
  const serverDir = path.join(REPO_ROOT, "server");
  const diskFiles = fs
    .readdirSync(serverDir)
    .filter((name) => name === "package.json" || name.endsWith(".mjs"))
    .sort();

  assert.ok(diskFiles.length > 0, "server directory should contain bundled files");
  for (const name of diskFiles) {
    assert.ok(
      libRs.includes(`include_str!("../server/${name}")`),
      `src/lib.rs must embed server/${name} in SERVER_FILES`
    );
  }
});

test("resolveDxcPath honors explicit dxcPath, bundled DXC env, and fallback", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "shader-lsp-dxc-resolve-"));
  const fakeBundled = path.join(tmpDir, "dxc.exe");
  fs.writeFileSync(fakeBundled, "", "utf8");

  try {
    const envWithBundled = { ZED_SHADER_LSP_BUNDLED_DXC: fakeBundled };

    assert.equal(resolveDxcPath({}, envWithBundled), fakeBundled);
    assert.equal(resolveDxcPath({ dxcPath: "auto" }, envWithBundled), fakeBundled);
    assert.equal(resolveDxcPath({ dxcPath: "dxc" }, envWithBundled), fakeBundled);
    assert.equal(
      resolveDxcPath({ dxcPath: "/custom/dxc" }, envWithBundled),
      "/custom/dxc"
    );
    assert.equal(resolveDxcPath({ dxcPath: "auto" }, {}), "dxc");
    assert.equal(
      resolveDxcPath({ dxcPath: "dxc" }, { ZED_SHADER_LSP_BUNDLED_DXC: path.join(tmpDir, "missing") }),
      "dxc"
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Multi-line functions, overloads, CBUFFER_START, resource methods, and commented directives", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "shader-lsp-advanced-"));
  const hlslPath = path.join(tmpDir, "Advanced.hlsl");
  const hlslUri = pathToFileURL(hlslPath).href;
  const hlslText = [
    '// #include "CommentedOut.hlsl"',
    "/* #define COMMENTED_MACRO 1 */",
    "#define MULTI_MACRO(a, b) \\",
    "    ((a) + (b))",
    "",
    "TEXTURE2D(_MainTex);",
    "SAMPLER(sampler_MainTex);",
    "",
    "CBUFFER_START(UnityPerMaterial)",
    "    float4 _Tint;",
    "CBUFFER_END",
    "",
    "float3 BlendColor(",
    "    float3 a,",
    "    float3 b)",
    "{",
    "    return lerp(a, b, 0.5);",
    "}",
    "",
    "half3 BlendColor(half3 a, half3 b, half t)",
    "{",
    "    return lerp(a, b, t);",
    "}",
    "",
    "float4 SampleTest(float2 uv)",
    "{",
    "    float4 c = _MainTex.Sample(sampler_MainTex, uv);",
    "    float3 d = BlendColor(c.rgb, _Tint.rgb);",
    "    return float4(d, 1.0);",
    "}",
  ].join("\n");
  fs.writeFileSync(hlslPath, hlslText, "utf8");

  const parsed = extractSymbolsFromText(hlslUri, hlslText);
  assert.equal(parsed.includes.length, 0, "commented #include must be ignored");
  assert.equal(parsed.macros.length, 1, "commented #define must be ignored");
  assert.equal(parsed.macros[0].name, "MULTI_MACRO");
  assert.ok(parsed.macros[0].body.includes("(a) + (b)"));
  assert.equal(parsed.cbuffers.length, 1);
  assert.equal(parsed.cbuffers[0].name, "UnityPerMaterial");
  assert.equal(parsed.cbuffers[0].fields[0].name, "_Tint");
  assert.equal(
    parsed.functions.filter((f) => f.name === "BlendColor").length,
    2,
    "multi-line and overloaded functions should both be indexed"
  );

  const client = new LspTestClient();
  try {
    await client.request("initialize", {
      workspaceFolders: [{ uri: pathToFileURL(tmpDir).href, name: "tmp" }],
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

    // Resource method completion on TEXTURE2D(_MainTex)
    const sampleDot = posOf(hlslText, "_MainTex.Sample");
    const texMethods = await client.request("textDocument/completion", {
      textDocument: { uri: hlslUri },
      position: { line: sampleDot.line, character: sampleDot.character + "_MainTex.".length },
    });
    assert.ok(texMethods.some((i) => i.label === "Sample"));
    assert.ok(texMethods.some((i) => i.label === "SampleLevel"));

    // Signature help on resource method `_MainTex.Sample(sampler_MainTex, uv)`
    const sampleUv = posOf(hlslText, ", uv)");
    const texSig = await client.request("textDocument/signatureHelp", {
      textDocument: { uri: hlslUri },
      position: { line: sampleUv.line, character: sampleUv.character + 2 },
    });
    assert.ok(texSig?.signatures?.[0]?.label.includes("Texture2D.Sample"));
    assert.equal(texSig.activeParameter, 1);

    // Go-to-definition on overloaded function returns both locations
    const callPos = posOf(hlslText, "BlendColor(c.rgb");
    const defs = await client.request("textDocument/definition", {
      textDocument: { uri: hlslUri },
      position: { line: callPos.line, character: callPos.character + 3 },
    });
    assert.ok(Array.isArray(defs) && defs.length === 2, "overloaded function should return 2 locations");

    // Builtin signature help on `lerp(a, b, 0.5)`
    const lerpArg3 = posOf(hlslText, "0.5)");
    const lerpSig = await client.request("textDocument/signatureHelp", {
      textDocument: { uri: hlslUri },
      position: { line: lerpArg3.line, character: lerpArg3.character },
    });
    assert.ok(lerpSig?.signatures?.[0]?.label.startsWith("lerp("));
    assert.equal(lerpSig.activeParameter, 2);
  } finally {
    await client.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("detectDxcTarget auto-detects compute kernel and shader stage pragmas", () => {
  const computeDoc = extractSymbolsFromText(
    pathToFileURL(path.resolve("Blur.compute")).href,
    "#pragma kernel BlurMain\n[numthreads(8,8,1)]\nvoid BlurMain(uint3 id : SV_DispatchThreadID) {}\n"
  );
  assert.deepEqual(detectDxcTarget(computeDoc, {}), {
    profile: "cs_6_0",
    entry: "BlurMain",
  });
  assert.deepEqual(
    detectDxcTarget(computeDoc, { dxcProfile: "cs_6_5", dxcEntry: "Custom" }),
    { profile: "cs_6_5", entry: "Custom" }
  );
});

test("Unity TEXTURE2D_SAMPLER2D, pragma keywords, workspace/symbol, foldingRange, and quick-fix codeAction", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "shader-lsp-v03-"));
  const libPath = path.join(tmpDir, "SharedLib.hlsl");
  const shaderPath = path.join(tmpDir, "Copy.shader");
  const libUri = pathToFileURL(libPath).href;
  const shaderUri = pathToFileURL(shaderPath).href;

  fs.writeFileSync(
    libPath,
    [
      "float4 HelperPostProcess(float4 c)",
      "{",
      "    return saturate(c);",
      "}",
    ].join("\n"),
    "utf8"
  );

  const shaderText = [
    'Shader "Hidden/PostProcessing/Copy"',
    "{",
    "    HLSLINCLUDE",
    "    #pragma multi_compile _ _KILL_NAN_ON",
    "    TEXTURE2D_SAMPLER2D(_MainTex, sampler_MainTex);",
    "",
    "    float4 SampleHelper(TEXTURE2D_PARAM(tex, samp), float2 uv)",
    "    {",
    "        return tex.Sample(samp, uv);",
    "    }",
    "",
    "    float4 Frag(float2 uv : TEXCOORD0) : SV_Target",
    "    {",
    "        float4 c = _MainTex.Sample(sampler_MainTex, uv);",
    "    #ifdef _KILL_NAN_ON",
    "        c = HelperPostProcess(c);",
    "    #endif",
    "        return c;",
    "    }",
    "    ENDHLSL",
    "}",
  ].join("\n");
  fs.writeFileSync(shaderPath, shaderText, "utf8");

  const client = new LspTestClient();
  try {
    const init = await client.request("initialize", {
      workspaceFolders: [{ uri: pathToFileURL(tmpDir).href, name: "tmp" }],
    });
    assert.equal(init.capabilities.workspaceSymbolProvider, true);
    assert.equal(init.capabilities.foldingRangeProvider, true);
    assert.equal(init.capabilities.codeActionProvider, true);
    client.notify("initialized", {});

    client.notify("textDocument/didOpen", {
      textDocument: {
        uri: shaderUri,
        languageId: "shaderlab",
        version: 1,
        text: shaderText,
      },
    });

    const cleanDiags = await client.waitForDiagnostics(shaderUri);
    assert.equal(cleanDiags.length, 0);

    // TEXTURE2D_SAMPLER2D -> `_MainTex.` suggests Texture2D methods
    const mainTexDot = posOf(shaderText, "_MainTex.Sample");
    const texComps = await client.request("textDocument/completion", {
      textDocument: { uri: shaderUri },
      position: { line: mainTexDot.line, character: mainTexDot.character + "_MainTex.".length },
    });
    assert.ok(texComps.some((i) => i.label === "Sample"));

    // TEXTURE2D_PARAM -> `tex.` inside SampleHelper suggests Texture2D methods
    const paramTexDot = posOf(shaderText, "tex.Sample");
    const paramComps = await client.request("textDocument/completion", {
      textDocument: { uri: shaderUri },
      position: { line: paramTexDot.line, character: paramTexDot.character + "tex.".length },
    });
    assert.ok(paramComps.some((i) => i.label === "SampleLevel"));

    // #pragma multi_compile keyword -> F12 from #ifdef _KILL_NAN_ON jumps to #pragma line
    const kwUse = posOf(shaderText, "_KILL_NAN_ON", 1);
    const kwDef = await client.request("textDocument/definition", {
      textDocument: { uri: shaderUri },
      position: { line: kwUse.line, character: kwUse.character + 3 },
    });
    const kwDecl = posOf(shaderText, "_KILL_NAN_ON", 0);
    assert.equal(kwDef?.uri, shaderUri);
    assert.equal(kwDef?.range.start.line, kwDecl.line);

    // Workspace fallback definition: HelperPostProcess is in unopened SharedLib.hlsl without #include
    const helperUse = posOf(shaderText, "HelperPostProcess");
    const wsDef = await client.request("textDocument/definition", {
      textDocument: { uri: shaderUri },
      position: { line: helperUse.line, character: helperUse.character + 3 },
    });
    assert.equal(wsDef?.uri, libUri);

    // workspace/symbol search finds symbols across unopened files
    const wsSyms = await client.request("workspace/symbol", { query: "HelperPost" });
    assert.ok(wsSyms.some((s) => s.name === "HelperPostProcess" && s.location.uri === libUri));

    // foldingRange includes Shader, HLSLINCLUDE, functions, and #ifdef..#endif
    const folds = await client.request("textDocument/foldingRange", {
      textDocument: { uri: shaderUri },
    });
    assert.ok(folds.length >= 4, `expected at least 4 folding ranges, got ${folds.length}`);
    const ifdefLine = posOf(shaderText, "#ifdef _KILL_NAN_ON").line;
    const endifLine = posOf(shaderText, "#endif").line;
    assert.ok(
      folds.some((f) => f.startLine === ifdefLine && f.endLine === endifLine),
      "foldingRange should include #ifdef..#endif block"
    );

    // Unclosed #ifdef diagnostic + quick-fix codeAction
    client.diagnostics.delete(shaderUri);
    client.notify("textDocument/didChange", {
      textDocument: { uri: shaderUri, version: 2 },
      contentChanges: [{ text: shaderText.replace("    #endif\n", "") }],
    });
    const ppDiags = await client.waitForDiagnostics(shaderUri);
    const unclosedIfDiag = ppDiags.find((d) => d.message.includes("Unclosed #ifdef"));
    assert.ok(unclosedIfDiag, "should report unclosed #ifdef directive");

    const actions = await client.request("textDocument/codeAction", {
      textDocument: { uri: shaderUri },
      range: unclosedIfDiag.range,
      context: { diagnostics: [unclosedIfDiag] },
    });
    assert.ok(
      actions.some((a) => a.title.includes("#endif") && a.edit?.changes?.[shaderUri]?.length === 1),
      "should provide quick-fix codeAction to insert #endif"
    );
  } finally {
    await client.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("v0.4 reading aids: #include_with_pragmas, CGIncludes, UE uplugin, Buffer[i].field, Call().field, typedef, #ifdef, #endif hover & inlayHint", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "shader-lsp-v04-"));

  // Fake Unity CGIncludes dir + nested UE plugin layout
  const cgIncludesDir = path.join(tmpDir, "FakeUnityEditor", "Editor", "Data", "CGIncludes");
  fs.mkdirSync(cgIncludesDir, { recursive: true });
  const unityCgPath = path.join(cgIncludesDir, "UnityCG.cginc");
  fs.writeFileSync(unityCgPath, "float4 UnityObjectToClipPos(float3 pos) { return float4(pos, 1); }\n", "utf8");

  const ueProjDir = path.join(tmpDir, "UEProj");
  const pluginDir = path.join(ueProjDir, "Plugins", "Marketplace", "VolumetricFX");
  const pluginShadersDir = path.join(pluginDir, "Shaders");
  fs.mkdirSync(pluginShadersDir, { recursive: true });
  fs.writeFileSync(path.join(ueProjDir, "Demo.uproject"), JSON.stringify({ EngineAssociation: "5.4" }), "utf8");
  fs.writeFileSync(path.join(pluginDir, "VolumetricFX.uplugin"), "{}", "utf8");
  const fxHeaderPath = path.join(pluginShadersDir, "FogCommon.ush");
  fs.writeFileSync(fxHeaderPath, "float ComputeFogDensity(float d) { return saturate(d); }\n", "utf8");

  const extraHelperPath = path.join(tmpDir, "StandaloneTypes.hlsl");
  fs.writeFileSync(
    extraHelperPath,
    [
      "struct LightInfo",
      "{",
      "    real3 direction;",
      "    real3 color;",
      "};",
      "",
      "LightInfo GetMainLight(float3 posWS)",
      "{",
      "    LightInfo l;",
      "    return l;",
      "}",
    ].join("\n"),
    "utf8"
  );

  const mainPath = path.join(tmpDir, "ReaderTest.hlsl");
  const mainUri = pathToFileURL(mainPath).href;
  const mainText = [
    '#include_with_pragmas "UnityCG.cginc"',
    '#pragma multi_compile _ _FOG_VOLUMETRIC',
    "#define MY_FEATURE_FLAG 1",
    "",
    "struct Particle",
    "{",
    "    float3 position;",
    "    real3 velocity;",
    "};",
    "",
    "typedef Particle ParticleData;",
    "StructuredBuffer<ParticleData> _Particles;",
    "",
    "float4 Evaluate(uint3 id : SV_DispatchThreadID)",
    "{",
    "    real4 acc = 0;",
    "#ifdef _FOG_VOLUMETRIC",
    "    float3 v = _Particles[id.x].velocity;",
    "    real3 d = GetMainLight(v).direction;",
    "    real3 swz = acc.rgb;",
    "    float3 a = v + d;",
    "    float3 b = a + swz;",
    "    acc.xyz = b;",
    "#endif",
    "    return acc;",
    "}",
  ].join("\n");
  fs.writeFileSync(mainPath, mainText, "utf8");

  const ueShaderPath = path.join(ueProjDir, "Shaders", "UsePlugin.usf");
  fs.mkdirSync(path.dirname(ueShaderPath), { recursive: true });
  const ueShaderUri = pathToFileURL(ueShaderPath).href;
  const ueShaderText = '#include "/Plugin/VolumetricFX/FogCommon.ush"\nfloat main() { return ComputeFogDensity(0.5); }\n';
  fs.writeFileSync(ueShaderPath, ueShaderText, "utf8");

  const client = new LspTestClient();
  try {
    const init = await client.request("initialize", {
      workspaceFolders: [{ uri: pathToFileURL(tmpDir).href, name: "tmp" }],
      initializationOptions: {
        unityEditorPath: path.join(tmpDir, "FakeUnityEditor"),
      },
    });
    assert.equal(init.capabilities.inlayHintProvider, true);
    client.notify("initialized", {});

    client.notify("textDocument/didOpen", {
      textDocument: { uri: mainUri, languageId: "hlsl", version: 1, text: mainText },
    });
    client.notify("textDocument/didOpen", {
      textDocument: { uri: ueShaderUri, languageId: "hlsl", version: 1, text: ueShaderText },
    });

    // 1. #include_with_pragmas "UnityCG.cginc" resolves via unityEditorPath -> CGIncludes
    const cgPos = posOf(mainText, "UnityCG.cginc");
    const cgDef = await client.request("textDocument/definition", {
      textDocument: { uri: mainUri },
      position: { line: cgPos.line, character: cgPos.character + 2 },
    });
    assert.equal(cgDef?.uri, pathToFileURL(unityCgPath).href);

    // 2. Nested UE .uplugin resolution for /Plugin/VolumetricFX/FogCommon.ush
    const ueIncPos = posOf(ueShaderText, "/Plugin/VolumetricFX/FogCommon.ush");
    const ueIncDef = await client.request("textDocument/definition", {
      textDocument: { uri: ueShaderUri },
      position: { line: ueIncPos.line, character: ueIncPos.character + 5 },
    });
    assert.equal(ueIncDef?.uri, pathToFileURL(fxHeaderPath).href);

    // 3. StructuredBuffer<typedef> subscript member completion, hover, definition (`_Particles[id.x].velocity`)
    const bufDot = posOf(mainText, "_Particles[id.x].velocity");
    const bufComp = await client.request("textDocument/completion", {
      textDocument: { uri: mainUri },
      position: { line: bufDot.line, character: bufDot.character + "_Particles[id.x].".length },
    });
    assert.ok(bufComp.some((i) => i.label === "velocity"));
    assert.ok(bufComp.some((i) => i.label === "position"));

    const bufHover = await client.request("textDocument/hover", {
      textDocument: { uri: mainUri },
      position: { line: bufDot.line, character: bufDot.character + "_Particles[id.x].vel".length },
    });
    assert.ok(bufHover?.contents?.value?.includes("struct Particle"));

    // 4. Function call return-type chain (`GetMainLight(v).direction` from unopened StandaloneTypes.hlsl!)
    const callDot = posOf(mainText, "GetMainLight(v).direction");
    const callComp = await client.request("textDocument/completion", {
      textDocument: { uri: mainUri },
      position: { line: callDot.line, character: callDot.character + "GetMainLight(v).".length },
    });
    assert.ok(callComp.some((i) => i.label === "direction"));
    assert.ok(callComp.some((i) => i.label === "color"));

    const callFieldDef = await client.request("textDocument/definition", {
      textDocument: { uri: mainUri },
      position: { line: callDot.line, character: callDot.character + "GetMainLight(v).dir".length },
    });
    assert.equal(callFieldDef?.uri, pathToFileURL(extraHelperPath).href);

    // 5. Workspace fallback hover on standalone symbol `GetMainLight`
    const callHover = await client.request("textDocument/hover", {
      textDocument: { uri: mainUri },
      position: { line: callDot.line, character: callDot.character + 4 },
    });
    assert.ok(callHover?.contents?.value?.includes("LightInfo GetMainLight"));
    assert.ok(callHover?.contents?.value?.includes("workspace"));

    // 6. Unity `real4` vector swizzle completion (`acc.rgb`)
    const realDot = posOf(mainText, "acc.rgb");
    const swzComp = await client.request("textDocument/completion", {
      textDocument: { uri: mainUri },
      position: { line: realDot.line, character: realDot.character + "acc.".length },
    });
    assert.ok(swzComp.some((i) => i.label === "rgb"));
    assert.ok(swzComp.some((i) => i.label === "xyzw"));

    // 7. #ifdef completion suggests #pragma multi_compile keyword & #define macro
    const ifdefPos = posOf(mainText, "#ifdef _FOG_VOLUMETRIC");
    const ifdefComp = await client.request("textDocument/completion", {
      textDocument: { uri: mainUri },
      position: { line: ifdefPos.line, character: ifdefPos.character + "#ifdef ".length },
    });
    assert.ok(ifdefComp.some((i) => i.label === "_FOG_VOLUMETRIC"));
    assert.ok(ifdefComp.some((i) => i.label === "MY_FEATURE_FLAG"));

    // 8. Hover on #endif & textDocument/inlayHint shows closing `#ifdef _FOG_VOLUMETRIC`
    const endifPos = posOf(mainText, "#endif");
    const endifHover = await client.request("textDocument/hover", {
      textDocument: { uri: mainUri },
      position: { line: endifPos.line, character: endifPos.character + 2 },
    });
    assert.ok(endifHover?.contents?.value?.includes("#ifdef _FOG_VOLUMETRIC"));

    const hints = await client.request("textDocument/inlayHint", {
      textDocument: { uri: mainUri },
      range: { start: { line: 0, character: 0 }, end: { line: 30, character: 0 } },
    });
    assert.ok(
      hints.some((h) => h.position.line === endifPos.line && h.label.includes("#ifdef _FOG_VOLUMETRIC")),
      `Expected #endif inlay hint, got: ${JSON.stringify(hints)}`
    );
  } finally {
    await client.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

function decodeSemanticTokens(data, lines) {
  const tokens = [];
  let line = 0;
  let col = 0;
  for (let i = 0; i < data.length; i += 5) {
    const deltaLine = data[i];
    const deltaStart = data[i + 1];
    const length = data[i + 2];
    const typeIdx = data[i + 3];
    const mods = data[i + 4];
    line += deltaLine;
    col = deltaLine === 0 ? col + deltaStart : deltaStart;
    tokens.push({
      line,
      col,
      length,
      text: (lines[line] ?? "").slice(col, col + length),
      type: SEMANTIC_TOKEN_TYPES[typeIdx],
      mods,
    });
  }
  return tokens;
}

test("v0.5 semanticTokens, parameter inlay hints, and ShaderLab grammar injection config", async () => {
  // Verify ShaderLab dedicated grammar & HLSL injection wiring
  const extToml = fs.readFileSync(path.join(REPO_ROOT, "extension.toml"), "utf8");
  assert.ok(extToml.includes("[grammars.shaderlab]"));
  const slConfig = fs.readFileSync(
    path.join(REPO_ROOT, "languages", "shaderlab", "config.toml"),
    "utf8"
  );
  assert.ok(slConfig.includes('grammar = "shaderlab"'));
  const slInject = fs.readFileSync(
    path.join(REPO_ROOT, "languages", "shaderlab", "injections.scm"),
    "utf8"
  );
  assert.ok(slInject.includes('injection.language "HLSL"'));

  const client = new LspTestClient();
  const shaderPath = path.join(UNITY_ROOT, "Assets", "Shaders", "SampleLit.shader");
  const shaderUri = pathToFileURL(shaderPath).href;
  const shaderText = fs.readFileSync(shaderPath, "utf8");
  const shaderLines = shaderText.split(/\r?\n/);

  try {
    const init = await client.request("initialize", {
      workspaceFolders: [{ uri: pathToFileURL(UNITY_ROOT).href, name: "unity" }],
    });
    assert.ok(init.capabilities.semanticTokensProvider?.full);
    client.notify("initialized", {});

    client.notify("textDocument/didOpen", {
      textDocument: {
        uri: shaderUri,
        languageId: "shaderlab",
        version: 1,
        text: shaderText,
      },
    });

    // Semantic tokens classify structs, properties, parameters, and functions inside HLSLPROGRAM
    const sem = await client.request("textDocument/semanticTokens/full", {
      textDocument: { uri: shaderUri },
    });
    assert.ok(Array.isArray(sem?.data) && sem.data.length > 0);
    const decoded = decodeSemanticTokens(sem.data, shaderLines);
    assert.ok(decoded.some((t) => t.text === "Attributes" && t.type === "struct"));
    assert.ok(decoded.some((t) => t.text === "_BaseColor" && t.type === "property"));
    assert.ok(decoded.some((t) => t.text === "IN" && t.type === "parameter"));
    assert.ok(decoded.some((t) => t.text === "ComputeRimLight" && t.type === "function"));

    // Parameter inlay hints on ComputeRimLight(IN.normalWS, float3(0, 0, 1), _RimPower)
    const rimCallLine = posOf(shaderText, "ComputeRimLight(").line;
    const hints = await client.request("textDocument/inlayHint", {
      textDocument: { uri: shaderUri },
      range: {
        start: { line: rimCallLine, character: 0 },
        end: { line: rimCallLine + 1, character: 0 },
      },
    });
    assert.ok(
      hints.some((h) => h.position.line === rimCallLine && h.kind === 2 && h.label.endsWith(":")),
      `Expected parameter inlay hint on ComputeRimLight call, got: ${JSON.stringify(hints)}`
    );
  } finally {
    await client.close();
  }
});
