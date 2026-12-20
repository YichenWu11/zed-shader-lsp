use std::path::Path;
use zed_extension_api::{self as zed, serde_json, settings::LspSettings, Result};

const SERVER_ID: &str = "zed-shader-lsp";

struct ShaderLspExtension;

impl ShaderLspExtension {
    fn resolve_server_script(
        &self,
        settings: Option<&serde_json::Value>,
    ) -> Result<String> {
        // 1. User-specified serverScript path in settings.json:
        //    "lsp": { "zed-shader-lsp": { "settings": { "serverPath": "<path-to>/zed-shader-lsp/server/index.mjs" } } }
        if let Some(path) = settings
            .and_then(|value| value.get("serverPath"))
            .and_then(|value| value.as_str())
            .filter(|s| !s.trim().is_empty())
        {
            return Ok(path.to_string());
        }

        // 2. Bundled script inside the extension work directory (when packaged/copied there)
        if let Ok(cwd) = std::env::current_dir() {
            let candidate = cwd.join("server").join("index.mjs");
            if Path::new(&candidate).exists() {
                return Ok(candidate.to_string_lossy().to_string());
            }
        }

        Err(
            "zed-shader-lsp server script not found. Please set \"lsp\": { \"zed-shader-lsp\": { \"settings\": { \"serverPath\": \"<path>/server/index.mjs\" } } } in Zed settings.json."
                .to_string(),
        )
    }
}

impl zed::Extension for ShaderLspExtension {
    fn new() -> Self {
        Self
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

        let node_path = zed::node_binary_path()?;
        let server_script = self.resolve_server_script(
            lsp_settings
                .as_ref()
                .and_then(|s| s.settings.as_ref()),
        )?;

        Ok(zed::Command {
            command: node_path,
            args: vec![server_script, "--stdio".to_string()],
            env: worktree.shell_env(),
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
