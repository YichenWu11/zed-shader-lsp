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

  listUnityPackages(unityRoot) {
    const names = new Set();
    const pkgDir = path.join(unityRoot, "Packages");
    if (existsDir(pkgDir)) {
      try {
        for (const entry of fs.readdirSync(pkgDir, { withFileTypes: true })) {
          if (entry.isDirectory()) names.add(entry.name);
        }
      } catch {
        // ignore
      }
    }
    const deps = this.readUnityManifest(unityRoot);
    for (const pkgName of Object.keys(deps)) {
      names.add(pkgName);
    }
    // Ensure Library/PackageCache index is populated
    this.getUnityPackageCacheDir(unityRoot, "");
    const cacheIndex = this.packageCacheIndex.get(unityRoot);
    if (cacheIndex) {
      for (const pkgName of cacheIndex.keys()) {
        names.add(pkgName);
      }
    }
    return [...names].sort();
  }

  listUnrealPlugins(ueRoot, projectRoot) {
    const names = new Set();
    const roots = [];
    if (projectRoot) roots.push(path.join(projectRoot, "Plugins"));
    if (ueRoot) {
      roots.push(path.join(ueRoot, "Engine", "Plugins"));
      roots.push(path.join(ueRoot, "Engine", "Plugins", "Runtime"));
    }
    for (const dir of roots) {
      if (!existsDir(dir)) continue;
      try {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          if (entry.isDirectory()) names.add(entry.name);
        }
      } catch {
        // ignore
      }
    }
    return [...names].sort();
  }

  getAdditionalIncludeDirs(fromFile) {
    const dirs = [];
    const seen = new Set();
    const add = (p) => {
      if (!p || !existsDir(p)) return;
      const key = path.resolve(p).toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      dirs.push(path.resolve(p));
    };

    if (fromFile) add(path.dirname(fromFile));
    const unityRoot = fromFile ? this.detectUnityRoot(fromFile) : null;
    if (unityRoot) {
      add(unityRoot);
      add(path.join(unityRoot, "Assets"));
    }
    const ueRoot = fromFile ? this.detectUnrealRoot(fromFile) : null;
    if (ueRoot) {
      add(path.join(ueRoot, "Engine", "Shaders"));
      add(path.join(ueRoot, "Engine", "Shaders", "Public"));
      add(path.join(ueRoot, "Engine", "Shaders", "Private"));
    }
    const projectRoot = fromFile ? this.detectProjectRoot(fromFile) : null;
    if (projectRoot) {
      add(path.join(projectRoot, "Shaders"));
    }
    if (Array.isArray(this.config.includeDirs)) {
      for (const d of this.config.includeDirs) add(d);
    }
    return dirs;
  }

  /**
   * Lists shader files/directories for completion inside #include "...".
   */
  suggestIncludeEntries(rawPrefix, fromFile) {
    const normalized = (rawPrefix || "").replace(/\\/g, "/");
    const lastSlash = normalized.lastIndexOf("/");
    const dirPart = lastSlash >= 0 ? normalized.slice(0, lastSlash + 1) : "";
    const filePrefix = (lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized).toLowerCase();

    const seen = new Set();
    const results = [];
    const pushEntry = (label, isDir) => {
      if (seen.has(label)) return;
      seen.add(label);
      results.push({ label, isDir });
    };

    const unityRoot = this.detectUnityRoot(fromFile);
    const ueRoot = this.detectUnrealRoot(fromFile);
    const projectRoot = this.detectProjectRoot(fromFile);

    // Virtual root suggestions when typing at top level
    if (!dirPart) {
      if (unityRoot) {
        if ("packages/".startsWith(filePrefix)) pushEntry("Packages/", true);
        if ("assets/".startsWith(filePrefix)) pushEntry("Assets/", true);
      }
      if (ueRoot && "/engine/".startsWith(filePrefix)) pushEntry("/Engine/", true);
      if (projectRoot && "/project/".startsWith(filePrefix)) pushEntry("/Project/", true);
      if ((ueRoot || projectRoot) && "/plugin/".startsWith(filePrefix)) {
        pushEntry("/Plugin/", true);
      }
    }

    // Unity `Packages/` package name listing (includes Library/PackageCache + manifest.json)
    if (unityRoot && dirPart === "Packages/") {
      for (const pkgName of this.listUnityPackages(unityRoot)) {
        if (pkgName.toLowerCase().startsWith(filePrefix)) {
          pushEntry(`${pkgName}/`, true);
        }
        if (results.length >= 60) return results;
      }
      return results;
    }

    // UE `/Plugin/` plugin name listing
    if ((ueRoot || projectRoot) && dirPart === "/Plugin/") {
      for (const pluginName of this.listUnrealPlugins(ueRoot, projectRoot)) {
        if (pluginName.toLowerCase().startsWith(filePrefix)) {
          pushEntry(`${pluginName}/`, true);
        }
        if (results.length >= 60) return results;
      }
      return results;
    }

    const searchDirs = [];
    const currentDir = path.dirname(fromFile);
    if (!dirPart.startsWith("/")) {
      searchDirs.push(path.resolve(currentDir, dirPart || "."));
    }

    if (unityRoot) {
      if (dirPart.startsWith("Packages/")) {
        const rest = dirPart.slice("Packages/".length);
        const slashIdx = rest.indexOf("/");
        if (slashIdx > 0) {
          const pkgName = rest.slice(0, slashIdx);
          const subDir = rest.slice(slashIdx + 1);
          const pkgRoot = this.resolveUnityPackageRoot(unityRoot, pkgName);
          if (pkgRoot) searchDirs.push(path.join(pkgRoot, subDir));
        }
      } else if (dirPart.startsWith("Assets/")) {
        searchDirs.push(path.join(unityRoot, dirPart));
      }
    }

    if (ueRoot && dirPart.startsWith("/Engine/")) {
      const rel = dirPart.slice("/Engine/".length);
      searchDirs.push(path.join(ueRoot, "Engine", "Shaders", rel));
      if (!rel) {
        searchDirs.push(path.join(ueRoot, "Engine", "Shaders", "Public"));
        searchDirs.push(path.join(ueRoot, "Engine", "Shaders", "Private"));
      }
    } else if (projectRoot && dirPart.startsWith("/Project/")) {
      const rel = dirPart.slice("/Project/".length);
      searchDirs.push(path.join(projectRoot, "Shaders", rel));
    } else if (dirPart.startsWith("/Plugin/")) {
      const rest = dirPart.slice("/Plugin/".length);
      const slashIdx = rest.indexOf("/");
      if (slashIdx > 0) {
        const pluginName = rest.slice(0, slashIdx);
        const subDir = rest.slice(slashIdx + 1);
        if (projectRoot) {
          searchDirs.push(path.join(projectRoot, "Plugins", pluginName, "Shaders", subDir));
        }
        if (ueRoot) {
          searchDirs.push(path.join(ueRoot, "Engine", "Plugins", pluginName, "Shaders", subDir));
          searchDirs.push(
            path.join(ueRoot, "Engine", "Plugins", "Runtime", pluginName, "Shaders", subDir)
          );
        }
      }
    }

    const extraDirs = Array.isArray(this.config.includeDirs) ? this.config.includeDirs : [];
    for (const dir of extraDirs) {
      searchDirs.push(path.resolve(dir, dirPart.startsWith("/") ? dirPart.slice(1) : dirPart));
    }

    for (const dir of searchDirs) {
      if (!existsDir(dir)) continue;
      let entries = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.name.toLowerCase().startsWith(filePrefix)) continue;
        if (entry.isDirectory()) {
          pushEntry(`${entry.name}/`, true);
        } else if (SHADER_EXTS.has(path.extname(entry.name).toLowerCase())) {
          pushEntry(entry.name, false);
        }
        if (results.length >= 60) return results;
      }
    }
    return results;
  }
}
