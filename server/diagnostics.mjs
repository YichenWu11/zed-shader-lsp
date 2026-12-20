import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DiagnosticSeverity } from "./builtins.mjs";

const activeDxcProcs = new Map(); // uri -> { child, cancelled }

export function cancelDiagnostics(uri) {
  const active = activeDxcProcs.get(uri);
  if (!active) return;
  active.cancelled = true;
  activeDxcProcs.delete(uri);
  try {
    active.child.kill();
  } catch {
    // process already exited
  }
}

function parseDxcOutput(stderr, tempFilePath) {
  const diagnostics = [];
  const normalizedTemp = path.resolve(tempFilePath).toLowerCase();
  const regex = /^(.*?):(\d+):(\d+):\s*(error|warning|note):\s*(.+)$/gm;
  let match;
  while ((match = regex.exec(stderr)) !== null) {
    const reportedFile = match[1].trim();
    const isSameFile =
      !reportedFile ||
      path.resolve(reportedFile).toLowerCase() === normalizedTemp ||
      reportedFile.toLowerCase().endsWith(path.basename(tempFilePath).toLowerCase());
    if (!isSameFile) continue;

    const line = Math.max(0, Number(match[2]) - 1);
    const col = Math.max(0, Number(match[3]) - 1);
    const level = match[4];
    const message = match[5].trim();
    const severity =
      level === "error"
        ? DiagnosticSeverity.Error
        : level === "warning"
          ? DiagnosticSeverity.Warning
          : DiagnosticSeverity.Information;

    diagnostics.push({
      range: {
        start: { line, character: col },
        end: { line, character: col + 1 },
      },
      severity,
      source: "dxc",
      message,
    });
  }
  return diagnostics;
}

export function resolveDxcPath(config = {}, env = process.env) {
  const raw = typeof config.dxcPath === "string" ? config.dxcPath.trim() : "";
  const lower = raw.toLowerCase();
  if (raw && lower !== "auto" && lower !== "dxc") {
    return raw;
  }
  const bundled =
    typeof env.ZED_SHADER_LSP_BUNDLED_DXC === "string"
      ? env.ZED_SHADER_LSP_BUNDLED_DXC.trim()
      : "";
  if (bundled && fs.existsSync(bundled)) {
    return bundled;
  }
  return raw && lower !== "auto" ? raw : "dxc";
}

export function detectDxcTarget(doc, config = {}) {
  const ext = path.extname(doc.filePath || "").toLowerCase();
  let profile = config.dxcProfile || "";
  let entry = config.dxcEntry || "";

  const pragmas = doc.pragmas || [];
  const kernelPragma = pragmas.find((p) => p.entryKind === "kernel" && p.entryName);
  const fragPragma = pragmas.find((p) => p.entryKind === "fragment" && p.entryName);
  const vertPragma = pragmas.find((p) => p.entryKind === "vertex" && p.entryName);

  if (!profile) {
    if (ext === ".compute" || kernelPragma) {
      profile = "cs_6_0";
    } else if (fragPragma) {
      profile = "ps_6_0";
    } else if (vertPragma) {
      profile = "vs_6_0";
    } else {
      const hasNumthreads = (doc.maskedLines || doc.lines || []).some((l) =>
        /\[\s*numthreads\s*\(/i.test(l)
      );
      profile = hasNumthreads ? "cs_6_0" : "ps_6_0";
    }
  }

  if (!entry) {
    if (profile.startsWith("cs_")) {
      if (kernelPragma) {
        entry = kernelPragma.entryName;
      } else {
        const csFn = (doc.functions || []).find((fn) => fn.name === "CSMain");
        entry = csFn ? csFn.name : (doc.functions?.[0]?.name || "CSMain");
      }
    } else if (profile.startsWith("vs_")) {
      entry = vertPragma?.entryName || "vert";
    } else if (fragPragma) {
      entry = fragPragma.entryName;
    } else {
      const hasMain = (doc.functions || []).some((fn) => fn.name === "main");
      const hasFrag = (doc.functions || []).some((fn) => fn.name === "frag");
      entry = hasMain ? "main" : hasFrag ? "frag" : "main";
    }
  }

  return { profile, entry };
}

function buildDxcEnv(dxcPath, env = process.env) {
  const bundledLib =
    typeof env.ZED_SHADER_LSP_BUNDLED_DXC_LIB === "string"
      ? env.ZED_SHADER_LSP_BUNDLED_DXC_LIB.trim()
      : "";
  const bundledBin =
    typeof env.ZED_SHADER_LSP_BUNDLED_DXC === "string"
      ? env.ZED_SHADER_LSP_BUNDLED_DXC.trim()
      : "";
  if (!bundledLib || !bundledBin || path.resolve(dxcPath) !== path.resolve(bundledBin)) {
    return env;
  }
  const nextEnv = { ...env };
  const sep = process.platform === "win32" ? ";" : ":";
  const prevLd = nextEnv.LD_LIBRARY_PATH || "";
  nextEnv.LD_LIBRARY_PATH = prevLd ? `${bundledLib}${sep}${prevLd}` : bundledLib;
  return nextEnv;
}

function runDxc(doc, text, includeResolver, config) {
  return new Promise((resolve) => {
    const ext = path.extname(doc.filePath || "").toLowerCase();
    // Skip .shader (ShaderLab wrapper) and .ush (include-only headers) unless explicitly forced
    if (ext === ".shader" || ext === ".ush") {
      resolve({ diagnostics: [], cancelled: false });
      return;
    }

    cancelDiagnostics(doc.uri);

    const dxcPath = resolveDxcPath(config);
    const dxcEnv = buildDxcEnv(dxcPath);
    const { profile, entry } = detectDxcTarget(doc, config);
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "zed-shader-lsp-"));
    const tempFile = path.join(tempDir, path.basename(doc.filePath || "shader.hlsl"));

    try {
      fs.writeFileSync(tempFile, text, "utf8");
    } catch {
      fs.rmSync(tempDir, { recursive: true, force: true });
      resolve({ diagnostics: [], cancelled: false });
      return;
    }

    const args = ["-T", profile, "-E", entry];
    const includeDirs =
      includeResolver && typeof includeResolver.getAdditionalIncludeDirs === "function"
        ? includeResolver.getAdditionalIncludeDirs(doc.filePath)
        : [path.dirname(doc.filePath || "."), ...(config.includeDirs || [])];
    for (const dir of includeDirs) {
      args.push("-I", dir);
    }
    if (Array.isArray(config.dxcArgs)) {
      args.push(...config.dxcArgs);
    }
    args.push("-Fo", path.join(tempDir, "out.dxil"), tempFile);

    const record = { child: null, cancelled: false };
    const child = execFile(
      dxcPath,
      args,
      { timeout: 5000, windowsHide: true, env: dxcEnv },
      (_err, _stdout, stderr) => {
        if (activeDxcProcs.get(doc.uri) === record) {
          activeDxcProcs.delete(doc.uri);
        }
        fs.rmSync(tempDir, { recursive: true, force: true });
        if (record.cancelled) {
          resolve({ diagnostics: [], cancelled: true });
          return;
        }
        if (!stderr) {
          resolve({ diagnostics: [], cancelled: false });
          return;
        }
        resolve({ diagnostics: parseDxcOutput(String(stderr), tempFile), cancelled: false });
      }
    );
    record.child = child;
    activeDxcProcs.set(doc.uri, record);
  });
}

export async function computeDiagnostics(doc, text, includeResolver, config = {}) {
  const diagnostics = [];

  // Safe ShaderLab block pairing check (e.g., HLSLPROGRAM missing ENDHLSL)
  if (doc.shaderLab) {
    for (const unclosed of doc.shaderLab.unclosedBlocks) {
      diagnostics.push({
        range: {
          start: { line: unclosed.startLine, character: 0 },
          end: { line: unclosed.startLine, character: unclosed.startKeyword.length },
        },
        severity: DiagnosticSeverity.Error,
        code: `unclosed-block:${unclosed.endKeyword}`,
        source: "zed-shader-lsp",
        message: `Unclosed ${unclosed.startKeyword} block (expected ${unclosed.endKeyword}).`,
      });
    }
  }

  // Safe preprocessor #if / #ifdef / #ifndef pairing check
  for (const unclosed of doc.unclosedDirectives || []) {
    diagnostics.push({
      range: {
        start: { line: unclosed.startLine, character: Math.max(0, unclosed.startChar) },
        end: {
          line: unclosed.startLine,
          character: Math.max(0, unclosed.startChar) + unclosed.kind.length,
        },
      },
      severity: DiagnosticSeverity.Error,
      code: "unclosed-pp:#endif",
      source: "zed-shader-lsp",
      message: `Unclosed ${unclosed.kind} directive (expected #endif).`,
    });
  }

  // Optional missing #include warnings (off by default to avoid UE generated-header noise)
  if (config.reportMissingIncludes) {
    for (const inc of doc.includes) {
      if (!includeResolver.resolve(inc.target, doc.filePath)) {
        diagnostics.push({
          range: {
            start: { line: inc.line, character: inc.startChar },
            end: { line: inc.line, character: inc.endChar },
          },
          severity: DiagnosticSeverity.Warning,
          source: "zed-shader-lsp",
          message: `Cannot resolve include "${inc.target}".`,
        });
      }
    }
  }

  // Optional DXC validation (off by default so Unity/UE engine dialect files stay quiet)
  if (config.enableDxc) {
    const { diagnostics: dxcDiagnostics, cancelled } = await runDxc(
      doc,
      text,
      includeResolver,
      config
    );
    if (cancelled) return null;
    diagnostics.push(...dxcDiagnostics);
  }

  return diagnostics;
}
