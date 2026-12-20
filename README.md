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

## 当前已实现能力

- **Unity ShaderLab（`.shader`）与 HLSL / `.cginc` / `.compute`**
  - 上下文感知与优先级排序补全：
    - `HLSLPROGRAM`/`CGPROGRAM` 外补全 ShaderLab 关键字、常用代码块片段与渲染状态值（`Cull` / `ZWrite` / `ZTest` / `Blend` 等）
    - 块内补全函数参数、局部变量、当前文件及递归 `#include` 符号、ShaderLab Property、`CBUFFER_START` 成员、`TEXTURE2D`/`SAMPLER` 资源、引擎宏与 HLSL 内建
    - **成员访问补全/悬停/跳转（`.`）**：支持 `struct` 字段（含跨文件与链式访问）、HLSL 向量 swizzle 及 `Texture2D`/`StructuredBuffer`/`ByteAddressBuffer` 等资源方法
  - `#pragma` 指令与入口函数补全（`#pragma vertex/fragment/kernel <fn>`），支持对 `#pragma` 入口名直接 F12 跳转到对应函数
  - `#include "..."` 路径补全与解析：支持相对路径、Unity `Packages/`（自动汇总 `Packages/`、`manifest.json` 与 `Library/PackageCache/`）与 `Assets/`
  - 多行函数声明/定义、函数重载（F12 返回多定义位置）、多行 `#define` 宏解析，自动忽略注释内的 `#include`/`#define`
  - **函数签名提示（Signature Help）**：支持项目函数（含重载）、函数宏、资源方法及 HLSL/引擎内建函数参数高亮
  - **查找引用（References）、同文件高亮（Document Highlight）与安全重命名（Rename）**：函数局部变量/参数重命名自动限定在当前函数作用域内
  - **层级文档大纲（Outline）**：`Shader` → `Properties` / `SubShader` → `Pass` → `struct`（含字段）/ `cbuffer`（含成员）/ 函数 / 宏
  - `HLSLPROGRAM` / `CGPROGRAM` 缺少 `ENDHLSL` / `ENDCG` 报错提示
- **Unreal Engine（`.usf` / `.ush`）**
  - `#include "/Engine/..."`、`"/Project/..."`、`"/Plugin/<Name>/..."` 虚拟路径解析、跳转与路径补全
  - **默认关闭 DXC 与缺失 `#include` 报错**，避免 UE 运行期生成头文件和引擎方言产生满屏误报
- **可选 DXC 校验（自动托管）**
  - 开启 `enableDxc: true` 后自动按 `#pragma kernel/vertex/fragment` 或 `[numthreads]` 推断入口与 profile、自动注入工程 include 目录，并在快速编辑时取消过期 DXC 子进程

## 零宿主机环境依赖（内置打包）

- **LSP 服务端内置**：`server/` 下的全部 ESM 模块会在编译 `extension.wasm` 时通过 `include_str!` 直接嵌入，首次启动自动释放到 Zed 扩展工作目录并按内容指纹自动更新，**无需在 `settings.json` 中手动配置 `serverPath`**。
- **Node.js 运行时免安装**：直接复用 Zed 内置托管的 Node.js（`zed::node_binary_path()`），且服务端零第三方 npm 依赖，不依赖系统 `node`。
- **可选 DXC 自动托管**：默认关闭 `enableDxc`（完全离线、零网络请求）。当开启 `enableDxc: true` 且未指定自定义 `dxcPath` 时，扩展会自动从微软官方 `microsoft/DirectXShaderCompiler` GitHub Releases 拉取并缓存对应平台的 `dxc`（Windows x64/arm64、Linux x64）到 Zed 扩展工作目录，无需本机预装 Vulkan SDK 或 Windows SDK（也可设 `"autoDownloadDxc": false` 关闭自动下载）。

## 运行服务端测试

无需 `npm install`（零外部依赖，需要 Node >= 18）：

```powershell
node --test test/lsp.test.mjs
```

## 在 Zed 中安装为开发扩展

> Zed 加载本地开发扩展时会通过 Rust 将扩展编译为 `extension.wasm`（`wasm32-wasip2`，纯 Wasm 编译无需本机 MSVC 链接器）。

1. **安装 Rust（`rustup`）**（仅本地源码开发扩展时需要）：
   ```powershell
   winget install -e --id Rustlang.Rustup
   ```
2. **加载开发扩展**：
   在 Zed 中按 `Ctrl+Shift+P`，执行 **`zed: install dev extension`**，选择本仓库根目录即可**开箱即用**，无需任何 `settings.json` 配置。
3. **可选配置**（在 Zed 的 `settings.json` 中按需覆盖，Windows: `%APPDATA%\Zed\settings.json`，macOS/Linux: `~/.config/zed/settings.json`）：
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
   - 如需启用 DXC 校验，将 `"enableDxc": true` 并重启语言服务即可自动下载并缓存官方 DXC；若希望指向本机已安装的 DXC，可将 `"dxcPath"` 填为具体路径。
   - 如在本地调试未重新打包的 `server/` 脚本，仍可选配 `"serverPath": "<path-to>/zed-shader-lsp/server/index.mjs"` 临时覆盖内置服务端。
   - 如打开的大型工程不在工作区根目录内，还可显式指定：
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

1. 将 `languages/shaderlab` 的 grammar 升级为固定 commit 的专用 `tree-sitter-shaderlab` 并补齐 `injections.scm`，实现更精确的 ShaderLab + 嵌入 HLSL 高亮。
2. 支持跨文件工作区级符号搜索（`workspace/symbol`）与未打开文件的全局引用索引。
3. 针对 Unity `#pragma multi_compile` / UE 宏分支引入更细的变体感知分析（条件编译 `#ifdef` 灰显/分支筛选）。
