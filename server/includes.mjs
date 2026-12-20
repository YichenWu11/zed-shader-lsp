import fs from "node:fs";
import os from "node:os";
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
    this.unityCGIncludesCache = new Map();
    this.uePluginMapCache = new Map();
    this.uprojectUnrealCache = new Map();
  }

  setWorkspaceRoots(roots) {
    this.workspaceRoots = roots.filter(Boolean).map((r) => path.resolve(r));
  }

  updateConfig(config) {
    this.config = { ...this.config, ...config };
    this.unityManifestCache.clear();
    this.packageCacheIndex.clear();
    this.unityCGIncludesCache.clear();
    this.uePluginMapCache.clear();
    this.uprojectUnrealCache.clear();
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

  detectUnityCGIncludesDir(unityRoot) {
    if (this.config.unityCGIncludesDir && existsDir(this.config.unityCGIncludesDir)) {
      return path.resolve(this.config.unityCGIncludesDir);
    }

    const cacheKey = unityRoot || "__global__";
    if (this.unityCGIncludesCache.has(cacheKey)) {
      return this.unityCGIncludesCache.get(cacheKey);
    }

    const checkEditorBase = (baseDir) => {
      if (!baseDir) return null;
      for (const rel of [
        ["Editor", "Data", "CGIncludes"],
        ["Data", "CGIncludes"],
        ["Contents", "CGIncludes"],
        ["Unity.app", "Contents", "CGIncludes"],
        ["CGIncludes"],
      ]) {
        const cand = path.join(baseDir, ...rel);
        if (existsDir(cand)) return cand;
      }
      return null;
    };

    let found = checkEditorBase(this.config.unityEditorPath);

    if (!found) {
      let version = "";
      if (unityRoot) {
        const versionFile = path.join(unityRoot, "ProjectSettings", "ProjectVersion.txt");
        try {
          const text = fs.readFileSync(versionFile, "utf8");
          const match = text.match(/m_EditorVersion:\s*(\S+)/);
          if (match) version = match[1].trim();
        } catch {
          // no ProjectVersion.txt
        }
      }

      const hubRoots = [];
      if (process.platform === "win32") {
        if (process.env.PROGRAMFILES) {
          hubRoots.push(path.join(process.env.PROGRAMFILES, "Unity", "Hub", "Editor"));
        }
        if (process.env["PROGRAMFILES(X86)"]) {
          hubRoots.push(path.join(process.env["PROGRAMFILES(X86)"], "Unity", "Hub", "Editor"));
        }
      } else if (process.platform === "darwin") {
        hubRoots.push("/Applications/Unity/Hub/Editor");
      } else {
        hubRoots.push(path.join(os.homedir(), "Unity", "Hub", "Editor"));
      }

      if (version) {
        for (const hubRoot of hubRoots) {
          found = checkEditorBase(path.join(hubRoot, version));
          if (found) break;
        }
      }

      // Fallback to latest installed Unity Editor in Unity Hub if exact project version isn't installed
      if (!found) {
        for (const hubRoot of hubRoots) {
          if (!existsDir(hubRoot)) continue;
          try {
            const versions = fs
              .readdirSync(hubRoot)
              .sort()
              .reverse();
            for (const ver of versions) {
              found = checkEditorBase(path.join(hubRoot, ver));
              if (found) break;
            }
          } catch {
            // ignore
          }
          if (found) break;
        }
      }
    }

    this.unityCGIncludesCache.set(cacheKey, found || null);
    return found || null;
  }

  detectUnrealRootFromProject(projectRoot) {
    if (!projectRoot) return null;
    if (this.uprojectUnrealCache.has(projectRoot)) {
      return this.uprojectUnrealCache.get(projectRoot);
    }

    let found = null;
    try {
      const uprojectFile = fs
        .readdirSync(projectRoot)
        .find((name) => name.endsWith(".uproject"));
      if (uprojectFile) {
        const parsed = JSON.parse(
          fs.readFileSync(path.join(projectRoot, uprojectFile), "utf8")
        );
        const assoc = typeof parsed.EngineAssociation === "string" ? parsed.EngineAssociation.trim() : "";
        if (assoc) {
          const candidates = [];
          if (/^\d+\.\d+/.test(assoc)) {
            if (process.platform === "win32" && process.env.PROGRAMFILES) {
              candidates.push(path.join(process.env.PROGRAMFILES, "Epic Games", `UE_${assoc}`));
            } else if (process.platform === "darwin") {
              candidates.push(path.join("/Users/Shared/Epic Games", `UE_${assoc}`));
            } else {
              candidates.push(path.join(os.homedir(), "UnrealEngine"));
            }
          } else if (existsDir(assoc)) {
            candidates.push(assoc);
          }
          for (const cand of candidates) {
            if (existsDir(path.join(cand, "Engine", "Shaders"))) {
              found = path.resolve(cand);
              break;
            }
          }
        }
      }
    } catch {
      // ignore malformed uproject
    }

    this.uprojectUnrealCache.set(projectRoot, found);
    return found;
  }

  detectUnrealRoot(fromFile) {
    if (this.config.unrealEngineRoot) {
      return path.resolve(this.config.unrealEngineRoot);
    }
    const envRoot = process.env.UNREAL_ENGINE_ROOT || process.env.UE_ROOT;
    if (envRoot && existsDir(path.join(envRoot, "Engine", "Shaders"))) {
      return path.resolve(envRoot);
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
    const projectRoot = this.detectProjectRoot(fromFile);
    if (projectRoot) {
      const fromProj = this.detectUnrealRootFromProject(projectRoot);
      if (fromProj) return fromProj;
    }
    return null;
  }

  getUnrealPluginShaderMap(ueRoot, projectRoot) {
    const cacheKey = `${ueRoot || ""}|${projectRoot || ""}`;
    if (this.uePluginMapCache.has(cacheKey)) {
      return this.uePluginMapCache.get(cacheKey);
    }

    const pluginMap = new Map(); // lowerName -> { name, shadersDir }
    const scanRoots = [];
    if (projectRoot) scanRoots.push(path.join(projectRoot, "Plugins"));
    if (ueRoot) scanRoots.push(path.join(ueRoot, "Engine", "Plugins"));

    const skipDirs = new Set([
      ".git",
      "intermediate",
      "binaries",
      "content",
      "source",
      "resources",
      "shaders",
      "saved",
    ]);

    const scanDir = (dir, depth) => {
      if (depth > 4 || !existsDir(dir)) return;
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      let hasUplugin = false;
      for (const entry of entries) {
        if (entry.isFile() && entry.name.endsWith(".uplugin")) {
          hasUplugin = true;
          const pluginName = entry.name.slice(0, -".uplugin".length);
          const shadersDir = path.join(dir, "Shaders");
          if (existsDir(shadersDir)) {
            const key = pluginName.toLowerCase();
            if (!pluginMap.has(key)) {
              pluginMap.set(key, { name: pluginName, shadersDir });
            }
          }
        }
      }
      if (hasUplugin) return;

      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (skipDirs.has(entry.name.toLowerCase())) continue;
        scanDir(path.join(dir, entry.name), depth + 1);
      }
    };

    for (const root of scanRoots) {
      scanDir(root, 0);
    }

    this.uePluginMapCache.set(cacheKey, pluginMap);
    return pluginMap;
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
      } else {
        // Unity Built-in CGIncludes (e.g. UnityCG.cginc, AutoLight.cginc, Lighting.cginc)
        const cgIncludes = this.detectUnityCGIncludesDir(unityRoot);
        if (cgIncludes) {
          candidates.push(path.join(cgIncludes, cleaned));
        }
      }
    } else if (this.config.unityCGIncludesDir || this.config.unityEditorPath) {
      const cgIncludes = this.detectUnityCGIncludesDir(null);
      if (cgIncludes) {
        candidates.push(path.join(cgIncludes, cleaned));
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
        const pluginMap = this.getUnrealPluginShaderMap(ueRoot, projectRoot);
        const discovered = pluginMap.get(pluginName.toLowerCase());
        if (discovered) {
          candidates.push(path.join(discovered.shadersDir, subPath));
        }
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
    const pluginMap = this.getUnrealPluginShaderMap(ueRoot, projectRoot);
    for (const info of pluginMap.values()) {
      names.add(info.name);
    }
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
      const cgIncludes = this.detectUnityCGIncludesDir(unityRoot);
      if (cgIncludes) add(cgIncludes);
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
      } else if (!dirPart.startsWith("/")) {
        const cgIncludes = this.detectUnityCGIncludesDir(unityRoot);
        if (cgIncludes) searchDirs.push(path.join(cgIncludes, dirPart));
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
        const pluginMap = this.getUnrealPluginShaderMap(ueRoot, projectRoot);
        const discovered = pluginMap.get(pluginName.toLowerCase());
        if (discovered) {
          searchDirs.push(path.join(discovered.shadersDir, subDir));
        }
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
