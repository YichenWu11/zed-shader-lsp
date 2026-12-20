use std::fs;
use std::path::Path;
use zed_extension_api::{self as zed, serde_json, settings::LspSettings, Result};

const SERVER_ID: &str = "zed-shader-lsp";
const BUNDLED_SERVER_DIR: &str = "server";
const BUNDLED_SERVER_ENTRY: &str = "server/index.mjs";
const BUNDLED_HASH_FILE: &str = "server/.bundle-hash";
const BUNDLED_DXC_DIR: &str = "dxc";
const DXC_GITHUB_REPO: &str = "microsoft/DirectXShaderCompiler";

const SERVER_FILES: &[(&str, &str)] = &[
    ("analyzer.mjs", include_str!("../server/analyzer.mjs")),
    ("builtins.mjs", include_str!("../server/builtins.mjs")),
    ("diagnostics.mjs", include_str!("../server/diagnostics.mjs")),
    ("includes.mjs", include_str!("../server/includes.mjs")),
    ("index.mjs", include_str!("../server/index.mjs")),
    ("indexer.mjs", include_str!("../server/indexer.mjs")),
    ("package.json", include_str!("../server/package.json")),
    ("shaderlab.mjs", include_str!("../server/shaderlab.mjs")),
    ("workspace.mjs", include_str!("../server/workspace.mjs")),
];

const fn fnv1a_update(mut hash: u64, bytes: &[u8]) -> u64 {
    let mut i = 0;
    while i < bytes.len() {
        hash ^= bytes[i] as u64;
        hash = hash.wrapping_mul(0x100000001b3);
        i += 1;
    }
    hash
}

const fn compute_bundle_hash() -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    let mut idx = 0;
    while idx < SERVER_FILES.len() {
        let (name, content) = SERVER_FILES[idx];
        hash = fnv1a_update(hash, name.as_bytes());
        hash = fnv1a_update(hash, &[0]);
        hash = fnv1a_update(hash, content.as_bytes());
        hash = fnv1a_update(hash, &[0xff]);
        idx += 1;
    }
    hash
}

const SERVER_BUNDLE_HASH: u64 = compute_bundle_hash();

struct DxcAssetSpec {
    rel_bin: &'static str,
    rel_lib_dir: Option<&'static str>,
    file_type: zed::DownloadedFileType,
    is_windows: bool,
    matches_asset: fn(&str) -> bool,
}

fn dxc_asset_spec() -> Option<DxcAssetSpec> {
    match zed::current_platform() {
        (zed::Os::Windows, zed::Architecture::X8664) => Some(DxcAssetSpec {
            rel_bin: "bin/x64/dxc.exe",
            rel_lib_dir: None,
            file_type: zed::DownloadedFileType::Zip,
            is_windows: true,
            matches_asset: |name| {
                let lower = name.to_ascii_lowercase();
                lower.starts_with("dxc_") && lower.ends_with(".zip")
            },
        }),
        (zed::Os::Windows, zed::Architecture::Aarch64) => Some(DxcAssetSpec {
            rel_bin: "bin/arm64/dxc.exe",
            rel_lib_dir: None,
            file_type: zed::DownloadedFileType::Zip,
            is_windows: true,
            matches_asset: |name| {
                let lower = name.to_ascii_lowercase();
                lower.starts_with("dxc_") && lower.ends_with(".zip")
            },
        }),
        (zed::Os::Linux, zed::Architecture::X8664) => Some(DxcAssetSpec {
            rel_bin: "bin/dxc",
            rel_lib_dir: Some("lib"),
            file_type: zed::DownloadedFileType::GzipTar,
            is_windows: false,
            matches_asset: |name| {
                let lower = name.to_ascii_lowercase();
                lower.starts_with("linux_dxc_") && lower.ends_with(".tar.gz")
            },
        }),
        _ => None,
    }
}

fn sanitize_host_path(path_str: String) -> String {
    let (os, _) = zed::current_platform();
    if os != zed::Os::Windows {
        return path_str;
    }

    let mut clean = path_str;
    // Strip WASI leading slash before extended-length prefix or drive letter (e.g. "/C:/..." or "/C:\...")
    if let Some(rest) = clean.strip_prefix("/\\\\?\\") {
        clean = rest.to_string();
    } else if let Some(rest) = clean.strip_prefix("//?/") {
        clean = rest.to_string();
    } else if let Some(rest) = clean.strip_prefix("\\\\?\\") {
        clean = rest.to_string();
    }

    let bytes = clean.as_bytes();
    if bytes.len() >= 3
        && (bytes[0] == b'/' || bytes[0] == b'\\')
        && bytes[1].is_ascii_alphabetic()
        && bytes[2] == b':'
    {
        clean.remove(0);
    }

    clean.replace('/', "\\")
}

fn work_dir_host_path(relative: &str) -> Result<String> {
    let cwd = std::env::current_dir()
        .map_err(|e| format!("failed to determine extension work directory: {e}"))?;
    let joined = cwd.join(relative);
    Ok(sanitize_host_path(joined.to_string_lossy().to_string()))
}

fn is_file(path: &str) -> bool {
    fs::metadata(path).map(|m| m.is_file()).unwrap_or(false)
}

fn sanitize_version_dir_name(version: &str) -> String {
    version
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || ch == '.' || ch == '-' || ch == '_' {
                ch
            } else {
                '_'
            }
        })
        .collect()
}

struct BundledDxc {
    bin_host_path: String,
    lib_host_dir: Option<String>,
}

struct ShaderLspExtension {
    cached_server_script: Option<String>,
    cached_dxc: Option<BundledDxc>,
}

impl ShaderLspExtension {
    fn ensure_bundled_server(&mut self) -> Result<String> {
        if let Some(path) = self.cached_server_script.as_ref() {
            if is_file(BUNDLED_SERVER_ENTRY) {
                return Ok(path.clone());
            }
        }

        let expected_hash = format!("{SERVER_BUNDLE_HASH:016x}");
        let current_hash = fs::read_to_string(BUNDLED_HASH_FILE).ok();
        let needs_extract = current_hash.as_deref().map(str::trim) != Some(expected_hash.as_str())
            || !SERVER_FILES
                .iter()
                .all(|(name, _)| is_file(&format!("{BUNDLED_SERVER_DIR}/{name}")));

        if needs_extract {
            fs::create_dir_all(BUNDLED_SERVER_DIR)
                .map_err(|e| format!("failed to create bundled server directory: {e}"))?;

            for (name, content) in SERVER_FILES {
                let target = format!("{BUNDLED_SERVER_DIR}/{name}");
                fs::write(&target, content)
                    .map_err(|e| format!("failed to extract bundled server file {name}: {e}"))?;
            }

            // Clean up any stale .mjs files from older extension versions
            if let Ok(entries) = fs::read_dir(BUNDLED_SERVER_DIR) {
                for entry in entries.flatten() {
                    if let Ok(file_name) = entry.file_name().into_string() {
                        if file_name.ends_with(".mjs")
                            && !SERVER_FILES
                                .iter()
                                .any(|(bundled, _)| *bundled == file_name)
                        {
                            let _ = fs::remove_file(entry.path());
                        }
                    }
                }
            }

            fs::write(BUNDLED_HASH_FILE, &expected_hash)
                .map_err(|e| format!("failed to write server bundle fingerprint: {e}"))?;
        }

        let host_entry = work_dir_host_path(BUNDLED_SERVER_ENTRY)?;
        self.cached_server_script = Some(host_entry.clone());
        Ok(host_entry)
    }

    fn resolve_server_script(&mut self, settings: Option<&serde_json::Value>) -> Result<String> {
        // 1. Optional developer/user override via settings.serverPath
        if let Some(path) = settings
            .and_then(|value| value.get("serverPath"))
            .and_then(|value| value.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Ok(path.to_string());
        }

        // 2. Default: self-contained LSP server embedded inside extension.wasm
        self.ensure_bundled_server()
    }

    fn find_existing_dxc(spec: &DxcAssetSpec) -> Result<Option<BundledDxc>> {
        let Ok(entries) = fs::read_dir(BUNDLED_DXC_DIR) else {
            return Ok(None);
        };

        let mut dirs: Vec<String> = entries
            .flatten()
            .filter(|e| e.file_type().map(|ft| ft.is_dir()).unwrap_or(false))
            .filter_map(|e| e.file_name().into_string().ok())
            .collect();
        // Prefer latest lexicographical version tag when multiple exist
        dirs.sort();
        dirs.reverse();

        for dir_name in dirs {
            let rel_bin = format!("{BUNDLED_DXC_DIR}/{dir_name}/{}", spec.rel_bin);
            if is_file(&rel_bin) {
                let bin_host_path = work_dir_host_path(&rel_bin)?;
                let lib_host_dir = match spec.rel_lib_dir {
                    Some(rel_lib) => {
                        let rel = format!("{BUNDLED_DXC_DIR}/{dir_name}/{rel_lib}");
                        if Path::new(&rel).exists() {
                            Some(work_dir_host_path(&rel)?)
                        } else {
                            None
                        }
                    }
                    None => None,
                };
                return Ok(Some(BundledDxc {
                    bin_host_path,
                    lib_host_dir,
                }));
            }
        }
        Ok(None)
    }

    fn ensure_bundled_dxc(
        &mut self,
        language_server_id: &zed::LanguageServerId,
    ) -> Result<Option<BundledDxc>> {
        let Some(spec) = dxc_asset_spec() else {
            return Ok(None);
        };

        if let Some(cached) = self.cached_dxc.as_ref() {
            return Ok(Some(BundledDxc {
                bin_host_path: cached.bin_host_path.clone(),
                lib_host_dir: cached.lib_host_dir.clone(),
            }));
        }

        // Reuse an already-downloaded bundled DXC without hitting the network
        if let Some(existing) = Self::find_existing_dxc(&spec)? {
            self.cached_dxc = Some(BundledDxc {
                bin_host_path: existing.bin_host_path.clone(),
                lib_host_dir: existing.lib_host_dir.clone(),
            });
            return Ok(Some(existing));
        }

        zed::set_language_server_installation_status(
            language_server_id,
            &zed::LanguageServerInstallationStatus::CheckingForUpdate,
        );

        let release = zed::latest_github_release(
            DXC_GITHUB_REPO,
            zed::GithubReleaseOptions {
                require_assets: true,
                pre_release: false,
            },
        )?;

        let asset = release
            .assets
            .iter()
            .find(|a| (spec.matches_asset)(&a.name))
            .ok_or_else(|| {
                format!(
                    "no compatible DXC release asset found in {} ({})",
                    DXC_GITHUB_REPO, release.version
                )
            })?;

        let version_dir = format!(
            "{BUNDLED_DXC_DIR}/{}",
            sanitize_version_dir_name(&release.version)
        );
        let rel_bin = format!("{version_dir}/{}", spec.rel_bin);

        if !is_file(&rel_bin) {
            zed::set_language_server_installation_status(
                language_server_id,
                &zed::LanguageServerInstallationStatus::Downloading,
            );
            fs::create_dir_all(BUNDLED_DXC_DIR)
                .map_err(|e| format!("failed to create bundled dxc directory: {e}"))?;
            zed::download_file(&asset.download_url, &version_dir, spec.file_type)
                .map_err(|e| format!("failed to download DXC archive {}: {e}", asset.name))?;
            if !spec.is_windows && is_file(&rel_bin) {
                let _ = zed::make_file_executable(&rel_bin);
            }
        }

        zed::set_language_server_installation_status(
            language_server_id,
            &zed::LanguageServerInstallationStatus::None,
        );

        if !is_file(&rel_bin) {
            return Err(format!(
                "downloaded DXC archive did not contain expected binary at {rel_bin}"
            ));
        }

        let bin_host_path = work_dir_host_path(&rel_bin)?;
        let lib_host_dir = match spec.rel_lib_dir {
            Some(rel_lib) => {
                let rel = format!("{version_dir}/{rel_lib}");
                if Path::new(&rel).exists() {
                    Some(work_dir_host_path(&rel)?)
                } else {
                    None
                }
            }
            None => None,
        };

        let result = BundledDxc {
            bin_host_path: bin_host_path.clone(),
            lib_host_dir: lib_host_dir.clone(),
        };
        self.cached_dxc = Some(BundledDxc {
            bin_host_path,
            lib_host_dir,
        });
        Ok(Some(result))
    }

    fn should_auto_manage_dxc(settings: Option<&serde_json::Value>) -> bool {
        let Some(settings) = settings else {
            return false;
        };
        let enable_dxc = settings
            .get("enableDxc")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        if !enable_dxc {
            return false;
        }
        let auto_download = settings
            .get("autoDownloadDxc")
            .and_then(|v| v.as_bool())
            .unwrap_or(true);
        if !auto_download {
            return false;
        }
        let has_custom_dxc_path = settings
            .get("dxcPath")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .is_some_and(|s| {
                !s.is_empty() && !s.eq_ignore_ascii_case("dxc") && !s.eq_ignore_ascii_case("auto")
            });
        !has_custom_dxc_path
    }
}

impl zed::Extension for ShaderLspExtension {
    fn new() -> Self {
        Self {
            cached_server_script: None,
            cached_dxc: None,
        }
    }

    fn language_server_command(
        &mut self,
        language_server_id: &zed::LanguageServerId,
        worktree: &zed::Worktree,
    ) -> Result<zed::Command> {
        let lsp_settings = LspSettings::for_worktree(language_server_id.as_ref(), worktree).ok();

        // Allow full override via lsp.zed-shader-lsp.binary.{path,arguments,env}
        if let Some(binary) = lsp_settings.as_ref().and_then(|s| s.binary.as_ref()) {
            if let Some(path) = binary.path.as_ref() {
                let args = binary.arguments.clone().unwrap_or_default();
                let mut env = worktree.shell_env();
                if let Some(extra_env) = binary.env.as_ref() {
                    for (k, v) in extra_env {
                        env.push((k.clone(), v.clone()));
                    }
                }
                return Ok(zed::Command {
                    command: path.clone(),
                    args,
                    env,
                });
            }
        }

        let settings_ref = lsp_settings.as_ref().and_then(|s| s.settings.as_ref());
        // Uses Zed's own managed Node.js runtime (no host Node.js required)
        let node_path = zed::node_binary_path()?;
        let server_script = self.resolve_server_script(settings_ref)?;
        let mut env = worktree.shell_env();

        // When enableDxc is enabled and no custom dxcPath is set, lazily download & cache official DXC
        if Self::should_auto_manage_dxc(settings_ref) {
            match self.ensure_bundled_dxc(language_server_id) {
                Ok(Some(dxc)) => {
                    env.push(("ZED_SHADER_LSP_BUNDLED_DXC".to_string(), dxc.bin_host_path));
                    if let Some(lib_dir) = dxc.lib_host_dir {
                        env.push(("ZED_SHADER_LSP_BUNDLED_DXC_LIB".to_string(), lib_dir));
                    }
                }
                Ok(None) => {}
                Err(_) => {
                    // Do not fail LSP startup if offline or GitHub API is unreachable;
                    // server will fall back to dxcPath / PATH when running DXC.
                    zed::set_language_server_installation_status(
                        language_server_id,
                        &zed::LanguageServerInstallationStatus::None,
                    );
                }
            }
        }

        Ok(zed::Command {
            command: node_path,
            args: vec![server_script, "--stdio".to_string()],
            env,
        })
    }

    fn language_server_initialization_options(
        &mut self,
        language_server_id: &zed::LanguageServerId,
        worktree: &zed::Worktree,
    ) -> Result<Option<serde_json::Value>> {
        let options = LspSettings::for_worktree(language_server_id.as_ref(), worktree)
            .ok()
            .and_then(|s| s.initialization_options);
        Ok(options)
    }

    fn language_server_workspace_configuration(
        &mut self,
        language_server_id: &zed::LanguageServerId,
        worktree: &zed::Worktree,
    ) -> Result<Option<serde_json::Value>> {
        let settings = LspSettings::for_worktree(language_server_id.as_ref(), worktree)
            .ok()
            .and_then(|s| s.settings);
        Ok(settings.map(|value| serde_json::json!({ SERVER_ID: value })))
    }
}

zed::register_extension!(ShaderLspExtension);
