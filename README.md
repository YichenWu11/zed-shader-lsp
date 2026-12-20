# zed-shader-lsp

面向 **Unity（ShaderLab / HLSL / `.cginc` / `.compute`）** 与 **Unreal Engine（`.usf` / `.ush`）** 的轻量级 Zed 扩展与零依赖 LSP 服务端。

## 目录结构

```text
zed-shader-lsp/
├── extension.toml        # Zed 扩展清单（语法与 LSP 注册）
├── Cargo.toml            # Zed Wasm 扩展工程（zed_extension_api 0.7.0）
├── src/lib.rs            # Zed Wasm 扩展入口（拉起 Node.js LSP 并透传设置）
├── languages/
│   ├── hlsl/             # .hlsl / .hlsli / .cginc / .hlslinc / .compute / .usf / .ush（tree-sitter-hlsl）
│   └── shaderlab/        # .shader（专用 tree-sitter-shaderlab + HLSL 语法注入）
├── server/               # 纯 ESM、零外部依赖 Node.js LSP 服务端（Node >= 18）
│   ├── index.mjs         # stdio JSON-RPC 2.0 主入口
│   ├── builtins.mjs      # HLSL / ShaderLab / Unity & UE 常用宏与语义
│   ├── shaderlab.mjs     # ShaderLab 区块（Properties / SubShader / Pass / HLSLPROGRAM）解析
│   ├── includes.mjs      # #include 解析（相对路径 + Unity Packages/Library + UE /Engine/）
│   ├── indexer.mjs       # 符号索引（struct / cbuffer / function / #define / Property / #include / #if）
│   ├── workspace.mjs     # 轻量工作区索引（workspace/symbol 与跨文件回退跳转/引用）
│   ├── analyzer.mjs      # 补全 / 悬停 / 跳转 / 签名 / 引用 / 重命名 / 大纲 / 折叠 / 快速修复
│   └── diagnostics.mjs   # ShaderLab 与 #if 闭合检查 + 可选缺失 include 检查 + 可选 DXC 校验
└── test/
    ├── fixtures/         # Unity 与 UE 测试夹具
    └── lsp.test.mjs      # node:test 端到端 stdio LSP 与 DXC 测试
```

## 当前已实现能力

- **Unity ShaderLab（`.shader`）与 HLSL / `.cginc` / `.compute`**
  - 上下文感知与优先级排序补全：
    - `HLSLPROGRAM`/`CGPROGRAM` 外补全 ShaderLab 关键字、常用代码块片段与渲染状态值（`Cull` / `ZWrite` / `ZTest` / `Blend` 等）
    - 块内补全函数参数、局部变量、当前文件及递归 `#include` 符号、ShaderLab Property、`CBUFFER_START` 成员、`TEXTURE2D`/`SAMPLER` 资源、引擎宏与 HLSL 内建
  - **成员访问补全/悬停/跳转（`.`）**：支持 `struct` 字段（含跨文件、链式访问、`typedef`/`using` 类型别名）、`StructuredBuffer<T>[i].field` 下标成员、函数返回值链式调用（如 `GetMainLight(...).direction`）、HLSL/Unity `real4` 向量 swizzle 及 `Texture2D`/`StructuredBuffer`/`ByteAddressBuffer` 等资源方法（支持 `TEXTURE2D_SAMPLER2D`、`TEXTURE2D_PARAM` 等双参数宏）
  - `#pragma` 指令与入口函数补全（`#pragma vertex/fragment/kernel <fn>`），支持 `#pragma` 入口名 F12 跳转，以及 `#pragma multi_compile` / `shader_feature` 变体关键字索引、跳转与 `#ifdef` / `defined(...)` 补全
  - `#include "..."` 与 `#include_with_pragmas "..."` 路径补全与解析：支持相对路径、Unity `Packages/`（自动汇总 `Packages/`、`manifest.json` 与 `Library/PackageCache/`）、`Assets/` 以及自动探测本机 Unity Hub `CGIncludes`（`UnityCG.cginc` 等内置头文件）
  - 多行函数声明/定义、函数重载（F12 返回多定义位置）、多行 `#define` 宏与 `typedef`/`using` 别名解析，自动忽略注释内的 `#include`/`#define`
  - **函数签名提示（Signature Help）**：支持项目函数（含重载）、函数宏、资源方法及 HLSL/引擎内建函数参数高亮
  - **全局工作区符号搜索（`workspace/symbol`，Zed `Ctrl+T`）与跨文件回退悬停/跳转/引用**：未显式 `#include` 或未打开的工程 Shader 文件中的函数/结构体/宏也可搜索、悬停、跳转与查找引用
  - **专用 ShaderLab 语法树 + HLSL 注入与语义高亮（`semanticTokens`）**：`.shader` 块外使用专用 `tree-sitter-shaderlab` 解析 `Shader` / `Properties` / `SubShader` / `Pass` / `Tags` / `Stencil` 并在 Zed 左侧 Outline 原生展示，`HLSLPROGRAM`/`HLSLINCLUDE`/`CGPROGRAM`/`CGINCLUDE` 块内精确注入 `HLSL`；配合 LSP Semantic Tokens 语义区分结构体、类型别名、ShaderLab Property、`cbuffer` 成员、函数参数与宏
  - **阅读辅助 Inlay Hints 与悬停**：悬停 `#endif` / `ENDHLSL` 显示对应起始条件与行号；自动为较长 `#if..#endif` 与 `HLSLPROGRAM..ENDHLSL` 提供行尾闭合提示，并为多参数函数调用提供形参名提示（支持 `"inlayHints"` / `"parameterInlayHints"` / `"semanticTokens"` 独立开关）
  - **同文件高亮（Document Highlight）与安全重命名（Rename）**：函数局部变量/参数重命名自动限定在当前函数作用域内
  - **层级大纲（Outline）与代码折叠（Folding Range）**：支持 `Shader` / `Properties` / `SubShader` / `Pass` / `HLSLPROGRAM` / `HLSLINCLUDE` / `struct` / `cbuffer` / 函数 / `#if..#endif` 折叠
  - **语法高亮与安全诊断 + 快速修复（Code Action）**：高亮 HLSL 内建类型、语义（`SV_Target` 等）、宏与 ShaderLab 渲染状态值；检查未闭合的 `HLSLPROGRAM`/`CGPROGRAM` 与 `#if`/`#ifdef`/`#ifndef` 并提供一键补全修复
- **Unreal Engine（`.usf` / `.ush`）**
  - `#include "/Engine/..."`、`"/Project/..."`、`"/Plugin/<Name>/..."` 虚拟路径解析、跳转与路径补全（支持读取 `.uproject` 的 `EngineAssociation` 自动定位引擎目录，并自动递归扫描 `*.uplugin` 识别任意嵌套插件目录）
  - **默认关闭 DXC 与缺失 `#include` 报错**，避免 UE 运行期生成头文件和引擎方言产生满屏误报
- **可选 DXC 校验（自动托管）**
  - 开启 `enableDxc: true` 后自动按 `#pragma kernel/vertex/fragment` 或 `[numthreads]` 推断入口与 profile、自动注入工程 include 目录，并在快速编辑时取消过期 DXC 子进程

## 环境依赖清单（在其他机器上配置）

### 依赖矩阵

| 依赖项 | 是否需要手动安装 | 说明 |
| --- | --- | --- |
| **Zed 编辑器** | 必需 | 宿主编辑器 |
| **Git** | 拉取源码时需要 | 用于 `git clone` 本仓库 |
| **Rust（`rustup` / `cargo`）** | **开发扩展安装时必需** | Zed 执行 `zed: install dev extension` 时会现场调用 `cargo` 编译 `extension.wasm`（纯 `wasm32-wasip2` 目标，**不需要**安装 VS / MSVC / C 编译器；树语法 `hlsl.wasm` 由 Zed 自动下载 `wasi-sdk` 编译） |
| **首次联网（GitHub / crates.io）** | **首次安装时必需** | 拉取 `zed_extension_api` crate 与 `tree-sitter-hlsl` 语法源码；安装完成后日常使用可完全离线 |
| **Node.js / npm** | **不需要**（仅跑本地单测时需要 Node >= 18） | 运行时直接复用 Zed 内置托管的 Node.js（`zed::node_binary_path()`），且 `server/` 零外部 npm 依赖、全部代码已嵌入 `extension.wasm` |
| **DXC（DirectX Shader Compiler）** | **不需要**（可选功能） | 默认 `enableDxc: false` 不使用 DXC。开启 `enableDxc: true` 时，Windows（x64/arm64）与 Linux（x64）会自动从微软官方 GitHub Release 下载并缓存 DXC 到 Zed 扩展目录；macOS 如需开启 DXC 可通过 Homebrew / Vulkan SDK 安装并放到 `PATH` 或配置 `dxcPath` |
| **FXC（`fxc.exe`）** | **不需要** | 老一代仅 Windows 的 SM5 闭源编译器，现代 Unity URP/HDRP 与 UE5 已全面转向 DXC；本插件不依赖也不内置 FXC |
| **Zed `settings.json` 配置** | **不需要** | 无需配置 `serverPath`，加载扩展后开箱即用 |

### 新机器快速安装步骤

1. **安装 Rust（`rustup`）**：
   - Windows：
     ```powershell
     winget install -e --id Rustlang.Rustup
     ```
   - macOS / Linux：
     ```bash
     curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
     ```
   安装完成后重启终端或 Zed，确保 `cargo` 与 `rustup` 在 `PATH` 中（Zed 会自动安装 `wasm32-wasip2` target）。
2. **拉取仓库**：
   ```bash
   git clone https://github.com/YichenWu11/zed-shader-lsp.git
   ```
3. **在 Zed 中加载为开发扩展**：
   按 `Ctrl+Shift+P`（macOS 为 `Cmd+Shift+P`），执行 **`zed: install dev extension`**，选择刚克隆的 `zed-shader-lsp` 目录即可直接生效，**无需修改 `settings.json`**。

> 如果未来上架至 Zed 官方扩展市场（`zed-industries/extensions`），Zed CI 会预编译 `extension.wasm` 与语法 `.wasm`，届时新机器连 Rust 和 Git 都无需安装，直接在 Zed Extensions 面板一键安装即可。

## 关于 DXC 与 FXC 的说明

- **DXC 是用来做什么的？**
  - 本插件的补全、悬停、跨文件跳转、签名提示、查找引用、重命名、大纲和 `HLSLPROGRAM`/`ENDHLSL` 配对检查全部由内置 Node.js LSP 独立完成，**不依赖 DXC**。
  - **DXC**（微软基于 LLVM/Clang 的现代 HLSL 编译器，支持 SM6.0+ 及 SPIR-V）在本插件中是**可选的真实编译诊断后端**：仅在开启 `enableDxc: true` 时，对独立 `.hlsl` / `.compute` 做真实编译，报告未声明变量、类型不匹配、参数错误、语法错误等诊断。
  - **为何默认关闭**：Unity `.shader` 与 UE `.usf`/`.ush` 高度依赖引擎编译期注入的宏、变体与运行期生成头文件，直接跑 DXC 容易误报；适合在独立 `.hlsl`/`.compute` 或配齐 `includeDirs`/`dxcArgs` 时按需开启。
- **需要 FXC 吗？**
  - **不需要**。FXC 是微软停止功能演进的老一代仅 Windows 闭源编译器（最高 SM5.1），无法跨平台自动分发，而现代 Unity URP/HDRP 和 UE5 已统一转向 DXC（且 DXC 支持 `-HV 2016`/`-HV 2018` 等旧语法兼容选项）。

## 可选配置（`settings.json`）

在 Zed 的 `settings.json`（Windows: `%APPDATA%\Zed\settings.json`，macOS/Linux: `~/.config/zed/settings.json`）中按需覆盖：

```json
"lsp": {
  "zed-shader-lsp": {
    "settings": {
      "includeDirs": [],
      "reportMissingIncludes": false,
      "enableDxc": false,
      "autoDownloadDxc": true,
      "dxcPath": "auto"
    }
  }
}
```

- 如需启用 DXC 校验，将 `"enableDxc": true` 并重启语言服务即可自动下载并缓存官方 DXC；若希望指向本机已安装的 DXC，可将 `"dxcPath"` 填为具体路径（并可设 `"autoDownloadDxc": false`）。
- 如在本地修改 `server/` 脚本调试且不想每次重编译 Wasm，可选配 `"serverPath": "<path-to>/zed-shader-lsp/server/index.mjs"` 临时覆盖内置服务端。
- 如打开的大型工程不在工作区根目录内，还可显式指定：
  - `"unityProjectRoot": "<path-to>/UnityProject"` / `"unityEditorPath": "<path-to>/UnityEditor"` / `"unityCGIncludesDir": "<path-to>/CGIncludes"`
  - `"unrealEngineRoot": "<path-to>/UnrealEngine"`
  - `"maxIncludeDepth": 3` / `"maxIncludeFiles": 32` / `"maxWorkspaceFiles": 500`
  - `"inlayHints": true` / `"parameterInlayHints": true` / `"semanticTokens": true`（可按喜好独立开关行尾提示、参数名提示与语义高亮）
  - `"dxcProfile": "ps_6_0"` / `"dxcEntry": "main"` / `"dxcArgs": []`
  - `"debug": true`（在 Zed 日志中查看服务端 stderr 输出）

## 运行本地测试

仅开发者本地跑单元测试时需要 Node >= 18（无需 `npm install`）：

```powershell
node --test test/lsp.test.mjs
```

## 后续可选方向

1. 针对 Unity `#pragma multi_compile` / UE 宏分支引入可选激活宏（`"defines": [...]`）的未激活分支灰显。
2. 对接可选格式化器（`textDocument/formatting`）与面向 `.shader` 内部 `HLSLPROGRAM` 块的 DXC 诊断映射。
