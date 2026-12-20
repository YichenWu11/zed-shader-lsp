import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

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

export function uriToPath(uri) {
  if (!uri) return "";
  if (uri.startsWith("file://")) {
    return fileURLToPath(uri);
  }
  return uri;
}

export function pathToUri(filePath) {
  return pathToFileURL(path.resolve(filePath)).href;
}

function existsFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function existsDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function findUp(startDir, predicate, maxDepth = 10) {
  let dir = path.resolve(startDir);
  for (let i = 0; i < maxDepth; i++) {
    if (predicate(dir)) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

export class IncludeResolver {
  constructor(config = {}) {
    this.config = config;
    this.workspaceRoots = [];
    this.unityManifestCache = new Map();
    this.packageCacheIndex = new Map();
  }

  setWorkspaceRoots(roots) {
    this.workspaceRoots = roots.filter(Boolean).map((r) => path.resolve(r));
  }

  updateConfig(config) {
    this.config = { ...this.config, ...config };
    this.unityManifestCache.clear();
    this.packageCacheIndex.clear();
  }

  detectUnityRoot(fromFile) {
    if (this.config.unityProjectRoot) {
      return path.resolve(this.config.unityProjectRoot);
    }
    const startDir = path.dirname(fromFile);
    return findUp(
      startDir,
      (dir) =>
        existsDir(path.join(dir, "Assets")) &&
        existsFile(path.join(dir, "Packages", "manifest.json"))
    );
  }

  detectUnrealRoot(fromFile) {
    if (this.config.unrealEngineRoot) {
      return path.resolve(this.config.unrealEngineRoot);
    }
    const startDir = path.dirname(fromFile);
    const hit = findUp(startDir, (dir) =>
      existsDir(path.join(dir, "Engine", "Shaders"))
    );
    if (hit) return hit;
    for (const root of this.workspaceRoots) {
      if (existsDir(path.join(root, "Engine", "Shaders"))) {
        return root;
      }
    }
    return null;
  }

  detectProjectRoot(fromFile) {
    const startDir = path.dirname(fromFile);
    return findUp(startDir, (dir) => {
      try {
        return fs.readdirSync(dir).some((name) => name.endsWith(".uproject"));
      } catch {
        return false;
      }
    });
  }

  readUnityManifest(unityRoot) {
    if (this.unityManifestCache.has(unityRoot)) {
      return this.unityManifestCache.get(unityRoot);
    }
    const manifestPath = path.join(unityRoot, "Packages", "manifest.json");
    let deps = {};
    try {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      deps = parsed.dependencies || {};
    } catch {
      deps = {};
    }
    this.unityManifestCache.set(unityRoot, deps);
    return deps;
  }

  getUnityPackageCacheDir(unityRoot, pkgName) {
    let index = this.packageCacheIndex.get(unityRoot);
    if (!index) {
      index = new Map();
      const cacheRoot = path.join(unityRoot, "Library", "PackageCache");
      if (existsDir(cacheRoot)) {
        try {
          for (const entry of fs.readdirSync(cacheRoot)) {
            const atIdx = entry.indexOf("@");
            if (atIdx > 0) {
              const name = entry.slice(0, atIdx);
              if (!index.has(name)) {
                index.set(name, path.join(cacheRoot, entry));
              }
            }
          }
        } catch {
          // ignore unreadable cache
        }
      }
      this.packageCacheIndex.set(unityRoot, index);
    }
    return index.get(pkgName) || null;
  }

  resolveUnityPackageRoot(unityRoot, pkgName) {
    // 1. Embedded / local package under Packages/<pkgName>
    const embedded = path.join(unityRoot, "Packages", pkgName);
    if (existsDir(embedded)) return embedded;

    // 2. manifest.json file: reference
    const deps = this.readUnityManifest(unityRoot);
    const spec = deps[pkgName];
    if (typeof spec === "string" && spec.startsWith("file:")) {
      const rel = spec.slice("file:".length);
      const target = path.resolve(unityRoot, "Packages", rel);
      if (existsDir(target)) return target;
    }

    // 3. Library/PackageCache/<pkgName>@<version-or-hash>
    return this.getUnityPackageCacheDir(unityRoot, pkgName);
  }

  resolve(rawInclude, fromFile) {
    if (!rawInclude || !fromFile) return null;
    const cleaned = rawInclude.trim().replace(/\\/g, "/");
    if (!cleaned) return null;

    const currentDir = path.dirname(fromFile);
    const candidates = [];

    // 1. Relative to current file
    candidates.push(path.resolve(currentDir, cleaned));

    // 2. Unity virtual paths: Packages/<pkg>/... and Assets/...
    const unityRoot = this.detectUnityRoot(fromFile);
    if (unityRoot) {
      if (cleaned.startsWith("Packages/")) {
        const rest = cleaned.slice("Packages/".length);
        const slashIdx = rest.indexOf("/");
        if (slashIdx > 0) {
          const pkgName = rest.slice(0, slashIdx);
          const subPath = rest.slice(slashIdx + 1);
          const pkgRoot = this.resolveUnityPackageRoot(unityRoot, pkgName);
          if (pkgRoot) {
            candidates.push(path.join(pkgRoot, subPath));
          }
        }
        candidates.push(path.join(unityRoot, cleaned));
      } else if (cleaned.startsWith("Assets/")) {
        candidates.push(path.join(unityRoot, cleaned));
      }
    }

    // 3. Unreal Engine virtual paths: /Engine/... , /Project/... , /Plugin/<Name>/...
    const ueRoot = this.detectUnrealRoot(fromFile);
    const projectRoot = this.detectProjectRoot(fromFile);
    if (cleaned.startsWith("/Engine/")) {
      const rel = cleaned.slice("/Engine/".length);
      if (ueRoot) {
        const shadersRoot = path.join(ueRoot, "Engine", "Shaders");
        candidates.push(path.join(shadersRoot, rel));
        candidates.push(path.join(shadersRoot, "Public", rel));
        candidates.push(path.join(shadersRoot, "Private", rel));
        // Generated headers sometimes live under Engine/Shaders/Generated or Intermediate
        candidates.push(path.join(ueRoot, cleaned.slice(1)));
      }
    } else if (cleaned.startsWith("/Project/") && projectRoot) {
      const rel = cleaned.slice("/Project/".length);
      candidates.push(path.join(projectRoot, "Shaders", rel));
    } else if (cleaned.startsWith("/Plugin/")) {
      const rest = cleaned.slice("/Plugin/".length);
      const slashIdx = rest.indexOf("/");
      if (slashIdx > 0) {
        const pluginName = rest.slice(0, slashIdx);
        const subPath = rest.slice(slashIdx + 1);
        if (projectRoot) {
          candidates.push(path.join(projectRoot, "Plugins", pluginName, "Shaders", subPath));
        }
        if (ueRoot) {
          candidates.push(path.join(ueRoot, "Engine", "Plugins", pluginName, "Shaders", subPath));
          candidates.push(path.join(ueRoot, "Engine", "Plugins", "Runtime", pluginName, "Shaders", subPath));
        }
      }
    }

    // 4. Configured includeDirs and workspace roots
    const extraDirs = Array.isArray(this.config.includeDirs) ? this.config.includeDirs : [];
    for (const dir of [...extraDirs, ...this.workspaceRoots]) {
      const rel = cleaned.startsWith("/") ? cleaned.slice(1) : cleaned;
      candidates.push(path.resolve(dir, rel));
    }

    for (const candidate of candidates) {
      if (existsFile(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  /**
   * Lists shader files/directories for completion inside #include "...".
   */
  suggestIncludeEntries(rawPrefix, fromFile) {
    const normalized = (rawPrefix || "").replace(/\\/g, "/");
    const lastSlash = normalized.lastIndexOf("/");
    const dirPart = lastSlash >= 0 ? normalized.slice(0, lastSlash + 1) : "";
    const filePrefix = (lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized).toLowerCase();

    const searchDirs = [];
    const currentDir = path.dirname(fromFile);
    searchDirs.push(path.resolve(currentDir, dirPart || "."));

    const unityRoot = this.detectUnityRoot(fromFile);
    if (unityRoot && dirPart.startsWith("Packages/")) {
      const rest = dirPart.slice("Packages/".length);
      const slashIdx = rest.indexOf("/");
      if (slashIdx > 0) {
        const pkgName = rest.slice(0, slashIdx);
        const subDir = rest.slice(slashIdx + 1);
        const pkgRoot = this.resolveUnityPackageRoot(unityRoot, pkgName);
        if (pkgRoot) searchDirs.push(path.join(pkgRoot, subDir));
      } else {
        const pkgDir = path.join(unityRoot, "Packages");
        if (existsDir(pkgDir)) searchDirs.push(pkgDir);
      }
    }

    const ueRoot = this.detectUnrealRoot(fromFile);
    if (ueRoot && dirPart.startsWith("/Engine/")) {
      const rel = dirPart.slice("/Engine/".length);
      searchDirs.push(path.join(ueRoot, "Engine", "Shaders", rel));
    }

    const extraDirs = Array.isArray(this.config.includeDirs) ? this.config.includeDirs : [];
    for (const dir of extraDirs) {
      searchDirs.push(path.resolve(dir, dirPart.startsWith("/") ? dirPart.slice(1) : dirPart));
    }

    const seen = new Set();
    const results = [];
    for (const dir of searchDirs) {
      if (!existsDir(dir)) continue;
      let entries = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (seen.has(entry.name)) continue;
        if (!entry.name.toLowerCase().startsWith(filePrefix)) continue;
        if (entry.isDirectory()) {
          seen.add(entry.name);
          results.push({ label: `${entry.name}/`, isDir: true });
        } else if (SHADER_EXTS.has(path.extname(entry.name).toLowerCase())) {
          seen.add(entry.name);
          results.push({ label: entry.name, isDir: false });
        }
        if (results.length >= 60) return results;
      }
    }
    return results;
  }
}
