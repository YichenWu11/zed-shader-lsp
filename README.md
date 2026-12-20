# zed-shader-lsp

面向 **Unity（ShaderLab / HLSL / `.cginc` / `.compute`）** 与 **Unreal Engine（`.usf` / `.ush`）** 的轻量级 Zed 扩展与零依赖 LSP 服务端。

## 目录结构

```text
zed-shader-lsp/
├── extension.toml        # Zed 扩展清单（语法与 LSP 注册）
├── Cargo.toml            # Zed Wasm 扩展工程（zed_extension_api 0.7.0）
├── src/lib.rs            # Zed Wasm 扩展入口（拉起 Node.js LSP 并透传设置）
├── languages/
│   ├── hlsl/             # .hlsl / .hlsli / .cginc / .hlslinc / .compute / .usf / .ush
│   └── shaderlab/        # .shader（当前先复用 tree-sitter-hlsl 语法做基础高亮）
├── server/               # 纯 ESM、零外部依赖 Node.js LSP 服务端（Node >= 18）
│   ├── index.mjs         # stdio JSON-RPC 2.0 主入口
│   ├── builtins.mjs      # HLSL / ShaderLab / Unity & UE 常用宏与语义
│   ├── shaderlab.mjs     # ShaderLab 区块（Properties / SubShader / Pass / HLSLPROGRAM）解析
│   ├── includes.mjs      # #include 解析（相对路径 + Unity Packages/Library + UE /Engine/）
│   ├── indexer.mjs       # 符号索引（struct / cbuffer / function / #define / Property / #include）
│   ├── analyzer.mjs      # 补全 / 悬停 / 跳转定义 / 文档大纲
│   └── diagnostics.mjs   # ShaderLab 闭合检查 + 可选缺失 include 检查 + 可选 DXC 校验
└── test/
    ├── fixtures/         # Unity 与 UE 测试夹具
    └── lsp.test.mjs      # node:test 端到端 stdio LSP 与 DXC 测试
```

## 当前已实现能力（第一版可用）

- **Unity ShaderLab（`.shader`）**
  - 上下文感知补全：`HLSLPROGRAM`/`CGPROGRAM` 外补全 ShaderLab 关键字与渲染状态，块内补全 HLSL 类型/内建函数/语义/本地及引入符号/ShaderLab Property（如 `_BaseColor`）
  - `#pragma` 指令补全、`#include "..."` 路径补全
  - `Properties`、`SubShader`、`Pass`、HLSL `struct`/`cbuffer`/函数/`#define` 大纲（Outline）
  - 悬停文档：ShaderLab 属性详情、函数/宏/结构体签名、内建函数说明、`#include` 解析结果
  - 跳转定义（F12 / Ctrl+Click）：`#include` 跳转到真实文件、跨文件跳转到引入文件中的函数/结构体/宏、ShaderLab Property 跳回 `Properties` 声明
  - `#include "Packages/<pkg>/..."` 解析：依次查 `Packages/<pkg>`、`Packages/manifest.json` 里的 `file:` 依赖、`Library/PackageCache/<pkg>@*`
  - `HLSLPROGRAM` / `CGPROGRAM` 缺少 `ENDHLSL` / `ENDCG` 报错提示
- **Unreal Engine（`.usf` / `.ush`）**
  - `#include "/Engine/..."`、`"/Project/..."`、`"/Plugin/<Name>/..."` 虚拟路径解析、跳转与补全
  - **默认关闭 DXC 与缺失 `#include` 报错**，避免 UE 运行期生成头文件和引擎方言产生满屏误报
- **可选 DXC 校验**
  - 可在设置中手动开启 `enableDxc: true`，调用本机 `dxc.exe` 对独立 `.hlsl` / `.compute` 做真实编译诊断

## 运行服务端测试

无需 `npm install`（零外部依赖，需要 Node >= 18）：

```powershell
node --test test/lsp.test.mjs
```

## 在 Zed 中安装为开发扩展

> Zed 要求带自定义 LSP 的扩展先通过 Rust 编译为 `extension.wasm`（`wasm32-wasip2`）。如本机尚未安装 `rustup`/`cargo`，按下面步骤装好即可加载。

1. **安装 Rust（`rustup`）**：
   ```powershell
   winget install -e --id Rustlang.Rustup
   ```
   安装完成后重新打开 Zed（确保 `cargo` 在 `PATH` 中，Zed 会自动拉取 `wasm32-wasip2` 目标和 `wasi-sdk`）。
2. **加载开发扩展**：
   在 Zed 中按 `Ctrl+Shift+P`，执行 **`zed: install dev extension`**，选择目录：
   ```text
   <path-to>/zed-shader-lsp
   ```
3. **在 Zed 的 `settings.json`（Windows: `%APPDATA%\Zed\settings.json`，macOS/Linux: `~/.config/zed/settings.json`）中配置服务端路径**：
   ```json
   "lsp": {
     "zed-shader-lsp": {
       "settings": {
         "serverPath": "<path-to>/zed-shader-lsp/server/index.mjs",
         "includeDirs": [],
         "reportMissingIncludes": false,
         "enableDxc": false,
         "dxcPath": "dxc"
       }
     }
   }
   ```
   （如果 `dxc` 不在 `PATH` 中，可将 `dxcPath` 填为实际可执行文件路径。）
   如打开的大型工程不在工作区根目录内，还可显式指定：
   - `"unityProjectRoot": "<path-to>/UnityProject"`
   - `"unrealEngineRoot": "<path-to>/UnrealEngine"`
   - `"maxIncludeDepth": 3` / `"maxIncludeFiles": 32`
   - `"dxcProfile": "ps_6_0"` / `"dxcEntry": "main"` / `"dxcArgs": []`
   - `"debug": true`（在 Zed 日志中查看服务端 stderr 输出）

## 后续初始化 Git 仓库

项目已内置 `.gitignore`，随时可初始化：

```powershell
cd zed-shader-lsp
git init
git add .
git commit -m "feat: initial zed-shader-lsp scaffold and Node LSP server"
```

## 后续演进建议

1. 将 `languages/shaderlab` 的 grammar 升级为固定 commit 的 `msagca/tree-sitter-shaderlab` 并补齐 `injections.scm`，实现更精确的 ShaderLab + 嵌入 HLSL 高亮。
2. 支持多行函数声明解析、`#include` 符号递归缓存按文件依赖失效、重命名/查找引用（`references`）。
3. 针对 Unity `#pragma multi_compile` / UE 宏分支引入更细的变体感知分析，或探索对接 `shader-sense` / `OmojiP/shaderlyn` 后端。
