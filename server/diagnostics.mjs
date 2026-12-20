import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DiagnosticSeverity } from "./builtins.mjs";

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

function runDxc(doc, text, config) {
  return new Promise((resolve) => {
    const ext = path.extname(doc.filePath || "").toLowerCase();
    // Skip .shader (ShaderLab wrapper) and .ush (include-only headers) unless explicitly forced
    if (ext === ".shader" || ext === ".ush") {
      resolve([]);
      return;
    }

    const dxcPath = config.dxcPath || "dxc";
    const profile =
      config.dxcProfile || (ext === ".compute" ? "cs_6_0" : "ps_6_0");
    const entry = config.dxcEntry || (ext === ".compute" ? "CSMain" : "main");
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "zed-shader-lsp-"));
    const tempFile = path.join(tempDir, path.basename(doc.filePath || "shader.hlsl"));

    try {
      fs.writeFileSync(tempFile, text, "utf8");
    } catch {
      fs.rmSync(tempDir, { recursive: true, force: true });
      resolve([]);
      return;
    }

    const args = ["-T", profile, "-E", entry, "-I", path.dirname(doc.filePath || ".")];
    if (Array.isArray(config.includeDirs)) {
      for (const dir of config.includeDirs) {
        args.push("-I", dir);
      }
    }
    if (Array.isArray(config.dxcArgs)) {
      args.push(...config.dxcArgs);
    }
    args.push("-Fo", path.join(tempDir, "out.dxil"), tempFile);

    execFile(dxcPath, args, { timeout: 5000, windowsHide: true }, (_err, _stdout, stderr) => {
      fs.rmSync(tempDir, { recursive: true, force: true });
      if (!stderr) {
        resolve([]);
        return;
      }
      resolve(parseDxcOutput(String(stderr), tempFile));
    });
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
        source: "zed-shader-lsp",
        message: `Unclosed ${unclosed.startKeyword} block (expected ${unclosed.endKeyword}).`,
      });
    }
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
    const dxcDiagnostics = await runDxc(doc, text, config);
    diagnostics.push(...dxcDiagnostics);
  }

  return diagnostics;
}
