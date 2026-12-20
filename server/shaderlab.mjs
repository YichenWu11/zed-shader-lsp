// Lightweight parser for Unity ShaderLab (.shader) files.
// Extracts Properties, SubShader/Pass outline ranges, and embedded HLSL/CG code blocks.

const BLOCK_PAIRS = [
  { start: "HLSLPROGRAM", end: "ENDHLSL", kind: "hlsl" },
  { start: "HLSLINCLUDE", end: "ENDHLSL", kind: "hlsl" },
  { start: "CGPROGRAM", end: "ENDCG", kind: "cg" },
  { start: "CGINCLUDE", end: "ENDCG", kind: "cg" },
];

export function stripLineComment(line) {
  let inString = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "\\" && inString) {
      i++;
      continue;
    }
    if (ch === "\"") {
      inString = !inString;
      continue;
    }
    if (!inString && ch === "/" && line[i + 1] === "/") {
      return line.slice(0, i);
    }
  }
  return line;
}

/**
 * Splits lines while tracking /* ... *\/ block comments, replacing commented
 * characters with spaces so line and column offsets remain exact.
 */
export function maskComments(lines) {
  let inBlock = false;
  return lines.map((line) => {
    let out = "";
    let inString = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      const next = line[i + 1];
      if (inBlock) {
        if (ch === "*" && next === "/") {
          out += "  ";
          i++;
          inBlock = false;
        } else {
          out += " ";
        }
        continue;
      }
      if (ch === "\\" && inString) {
        out += ch + (next ?? "");
        i++;
        continue;
      }
      if (ch === "\"") {
        inString = !inString;
        out += ch;
        continue;
      }
      if (!inString && ch === "/" && next === "/") {
        out += " ".repeat(line.length - i);
        break;
      }
      if (!inString && ch === "/" && next === "*") {
        out += "  ";
        i++;
        inBlock = true;
        continue;
      }
      out += ch;
    }
    return out;
  });
}

/**
 * Masks comments AND string literal contents with spaces while preserving line
 * and column offsets, for safe identifier/reference scanning.
 */
export function maskCommentsAndStrings(lines) {
  let inBlock = false;
  return lines.map((line) => {
    let out = "";
    let inString = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      const next = line[i + 1];
      if (inBlock) {
        if (ch === "*" && next === "/") {
          out += "  ";
          i++;
          inBlock = false;
        } else {
          out += " ";
        }
        continue;
      }
      if (inString) {
        if (ch === "\\" && next !== undefined) {
          out += "  ";
          i++;
          continue;
        }
        if (ch === "\"") {
          inString = false;
        }
        out += " ";
        continue;
      }
      if (ch === "\"") {
        inString = true;
        out += " ";
        continue;
      }
      if (ch === "/" && next === "/") {
        out += " ".repeat(line.length - i);
        break;
      }
      if (ch === "/" && next === "*") {
        out += "  ";
        i++;
        inBlock = true;
        continue;
      }
      out += ch;
    }
    return out;
  });
}

export function parseShaderLab(lines) {
  const masked = maskComments(lines);
  const codeBlocks = [];
  const unclosedBlocks = [];
  const properties = [];
  const sections = [];

  let activeBlock = null;
  let braceDepth = 0;
  let propertiesDepth = -1;
  let pendingPropertiesSection = null;
  let subShaderStack = [];
  let passStack = [];

  for (let lineIdx = 0; lineIdx < masked.length; lineIdx++) {
    const raw = lines[lineIdx];
    const code = masked[lineIdx];
    const trimmed = code.trim();

    if (!activeBlock) {
      const starter = BLOCK_PAIRS.find((p) =>
        new RegExp(`\\b${p.start}\\b`).test(trimmed)
      );
      if (starter) {
        activeBlock = {
          kind: starter.kind,
          startKeyword: starter.start,
          endKeyword: starter.end,
          startLine: lineIdx,
          endLine: masked.length - 1,
        };
        continue;
      }
    } else {
      if (new RegExp(`\\b${activeBlock.endKeyword}\\b`).test(trimmed)) {
        activeBlock.endLine = lineIdx;
        codeBlocks.push(activeBlock);
        activeBlock = null;
      }
      continue;
    }

    // Track Properties block (supports both K&R `Properties {` and Allman `Properties\n{`)
    if (propertiesDepth === -1 && /\bProperties\b/.test(trimmed)) {
      const propSec = {
        name: "Properties",
        startLine: lineIdx,
        endLine: lineIdx,
        kind: "Properties",
        depth: braceDepth,
      };
      sections.push(propSec);
      if (/\{/.test(code)) {
        propertiesDepth = braceDepth + 1;
      } else {
        pendingPropertiesSection = propSec;
      }
    } else if (pendingPropertiesSection && /\{/.test(code)) {
      propertiesDepth = braceDepth + 1;
      pendingPropertiesSection = null;
    } else if (propertiesDepth !== -1 && braceDepth >= propertiesDepth) {
      const propMatch = code.match(
        /^(\s*(?:\[[^\]]*\]\s*)*)([A-Za-z_]\w*)\s*\(\s*"([^"]*)"\s*,\s*((?:[^()=]|\([^)]*\))+?)\s*\)\s*=\s*(.+?)\s*$/
      );
      if (propMatch) {
        const leading = propMatch[1];
        const name = propMatch[2];
        const startChar = leading.length;
        properties.push({
          name,
          displayName: propMatch[3],
          propType: propMatch[4].trim(),
          defaultValue: propMatch[5].trim(),
          line: lineIdx,
          startChar,
          endChar: startChar + name.length,
        });
      }
    }

    // Track Shader / SubShader / Pass headings for outline
    const shaderMatch = code.match(/^\s*Shader\s+"([^"]+)"/);
    if (shaderMatch) {
      sections.push({
        name: `Shader "${shaderMatch[1]}"`,
        startLine: lineIdx,
        endLine: masked.length - 1,
        kind: "Shader",
        depth: braceDepth,
      });
    }
    if (/^\s*SubShader\b/.test(code)) {
      const sec = {
        name: `SubShader #${subShaderStack.length + 1}`,
        startLine: lineIdx,
        endLine: lineIdx,
        kind: "SubShader",
        depth: braceDepth,
      };
      sections.push(sec);
      subShaderStack.push(sec);
    }
    if (/^\s*Pass\b/.test(code)) {
      const sec = {
        name: `Pass #${passStack.length + 1}`,
        startLine: lineIdx,
        endLine: lineIdx,
        kind: "Pass",
        depth: braceDepth,
      };
      sections.push(sec);
      passStack.push(sec);
    }
    const nameMatch = code.match(/^\s*Name\s+"([^"]+)"/);
    if (nameMatch && passStack.length > 0) {
      passStack[passStack.length - 1].name = `Pass "${nameMatch[1]}"`;
    }

    for (const ch of code) {
      if (ch === "{") {
        braceDepth++;
      } else if (ch === "}") {
        braceDepth = Math.max(0, braceDepth - 1);
        if (propertiesDepth !== -1 && braceDepth < propertiesDepth) {
          const propSec = sections.find((s) => s.kind === "Properties");
          if (propSec) propSec.endLine = lineIdx;
          propertiesDepth = -1;
        }
        if (passStack.length > 0 && braceDepth <= passStack[passStack.length - 1].depth) {
          passStack.pop().endLine = lineIdx;
        }
        if (
          subShaderStack.length > 0 &&
          braceDepth <= subShaderStack[subShaderStack.length - 1].depth
        ) {
          subShaderStack.pop().endLine = lineIdx;
        }
      }
    }
  }

  if (activeBlock) {
    unclosedBlocks.push(activeBlock);
    codeBlocks.push(activeBlock);
  }

  return {
    codeBlocks,
    unclosedBlocks,
    properties,
    sections,
    maskedLines: masked,
  };
}

export function isInsideCodeBlock(shaderLabInfo, line) {
  if (!shaderLabInfo) return true;
  return shaderLabInfo.codeBlocks.some(
    (block) => line > block.startLine && line < block.endLine
  );
}
