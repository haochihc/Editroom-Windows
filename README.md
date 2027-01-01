# Editroom for Windows（非官方 Windows 二创版）

[![Version](https://img.shields.io/badge/version-2.0.2-green)]() [![Platform](https://img.shields.io/badge/platform-Windows%20x64-blue)]() [![Engine](https://img.shields.io/badge/Tauri%202-Rust-orange)]() [![License](https://img.shields.io/badge/license-MIT-yellow)]()

轻量、本地运行的 Windows 视频剪辑器。界面布局与操作逻辑参考 macOS 开源剪辑软件 **[Editroom](https://github.com/robbietilton/Editroom)**（Swift 原生应用），本项目在 Windows 上独立重写实现。**桌面壳采用 Tauri 2（Rust，v2.0.0 起替换 Electron）**：v2.0.2 主程序 `Editroom.exe` 为 **6.84MB**（v1.3.0 的 Electron 版是 239MB），界面仍是原生 HTML/CSS/JS + 内置 FFmpeg 9.1，免安装、解压即用。

### v2.0.2 两个版本：离线版 / 在线版

| | **离线版（Offline）** | **在线版（Online）** |
|---|---|---|
| 适合谁 | 想开箱即用、不想申请 API Key、素材涉密不能出本机 | 机器空间紧张、或者手里已经有 OpenAI 兼容语音接口（OpenAI / 硅基流动 / Groq / 自建网关等） |
| 自动字幕（ASR） | 内置 **whisper.cpp + ggml-base 多语言模型**，完全本机识别，断网也能用 | **不内置 whisper 运行时和模型**，改用你在字幕面板「云端语音识别设置」里填的 Base URL / 模型 / API Key，走标准 `/audio/transcriptions` 接口 |
| 其他功能 | 剪辑、转场、调色、导出、示波器、Magic 本地引擎、节拍/静音分析等全部一致 | 与离线版完全一致 |
| 解压后体积（实测） | **363.02MB**（其中 FFmpeg 210.7MB + whisper 运行时/模型 143.9MB + 主程序 6.84MB + 文档） | **217.61MB**（只有 FFmpeg 210.7MB + 主程序 6.84MB + 文档） |
| 发行压缩包（实测） | `Editroom-Windows-x64-Offline-v2.0.2.zip`，**211.05MB** | `Editroom-Windows-x64-Online-v2.0.2.zip`，**82.48MB** |
| 对比旧版 Electron v1.3.0 | 旧包解压 714.85MB / 压缩包 363.77MB / 壳 exe 239.36MB | 在线版解压体积只有旧版的 30%，压缩包约为旧版的四分之一 |

> 两个版本的界面、剪辑/导出/转场/调色/示波器/媒体库/工程文件完全一样，**唯一区别就是「自动字幕」走本地 whisper 还是走云端接口**；在线版没配接口时点识别会弹出明确提示，不会静默失败。在线版会把音频上传到你自己填写的识别服务，隐私说明见 [DISCLAIMER.md](DISCLAIMER.md) 第 4 节。

> **⚠️ 先看这里**
> - 本项目是**非官方二创 / 社区移植**，与 Editroom 原作者（Wonder Assembly LLC）**没有任何关联、合作或背书关系**，不是官方的 Windows 版本。完整说明见 **[二创声明.md](二创声明.md)**。
> - 本软件按 MIT 协议"现状"提供，不承担任何明示或默示担保；使用前请阅读 **[DISCLAIMER.md](DISCLAIMER.md)**（免责声明）。
> - 永久免费开源，**禁止倒卖**，禁止拿来冒充官方发布或收费分发。

---

## v2.0.2 工程打磨（2027-01-02）

在**不删功能**的前提下做了一轮性能、健壮性与安全性加固（离线版 / 在线版同步）：

- **本地媒体服务加固**：URL 加入 64 位随机令牌前缀（`/<令牌>/f/...`），本机其它网页/进程无法再直接通过随机端口读取任意文件；非法 Range 一律返回 416、支持 `If-None-Match`/ETag 304；缓存目录文件返回 `immutable` 长缓存、源素材返回 `no-cache`；启用 `TCP_NODELAY`、流式发送改为 `io::copy`，不再每个连接堆 256KB 缓冲。
- **素材探测并行化**：单个视频的缩略图 / 胶片条 / 波形 3 个 FFmpeg 任务并行；批量导入按 CPU 核数（1~4 并发）分文件并行且保持原顺序。冷缓存实测单视频探测中位数 431ms → 352ms（首次冷盘 689ms → 360ms，约 1.9×），6 文件批量 1792ms → 1229ms（约 1.46×）。
- **定格截帧缓存修复**：原先缓存键里带当前时间戳，每次定格都重新生成一份文件、缓存无限膨胀；改为按「素材路径 + 时间点 + 宽度 + 文件大小/mtime」确定性复用。重复截同一帧 317ms → 91ms（约 3.5×），缓存文件 2 个 → 1 个；同时改为先写临时文件再原子改名。
- **倒放缓存防半截文件**：ffmpeg 先写临时文件，校验成功后再原子改名，避免中途取消/断电留下损坏 MP4 被下次当成有效缓存。
- **ASR 运行时自愈**：不再只看 `.ready.json` + exe + 模型是否存在；逐个核对 `whisper-cli.exe`、所有 DLL 和模型的字节大小，缺失/被隔离会自动重拷（原子替换 + 互斥锁）。实测改名 `whisper.dll` 后仍仅靠旧标记，v2.0.2 会自动恢复并识别成功。
- **取消响应 & 进程调度**：语音识别提取音频阶段也支持取消；临时工作目录加入进程号+序号避免并发撞名；FFmpeg 子进程轮询改为自适应 1ms→15ms，减少短命令等待空转。
- **Release 优化级别**：`opt-level` 从 `"s"`（偏体积）改为 `3`（偏性能），exe 5.41MB → 7.17MB；其它 LTO / strip / panic=abort 保持不变。

> 说明：所谓「性能提升 100 倍 / 代码砍 90% / 删一半代码库」在保留全部功能的前提下不符合工程事实——本项目耗时主要在外部 FFmpeg 编解码，壳层再优化也到不了 100 倍；核心功能代码约 1.4 万行都承载实际功能，硬删会破坏功能。本次按可验证的实测优化、真实缺陷修复和死代码清理交付。
## v2.0.1 修复（2026-12-29）

- **修复 Windows 下媒体库卡片拖不进时间线**：Tauri 2 默认开启系统级文件拖放，WebView2 在 Windows 上会吞掉页面内的 HTML5 drag 事件，导致「把素材从左侧拖到时间线」、卡片拖到分类、拖拽排序在 2.0.0 里没反应。2.0.1 改为 Tauri 版用 Pointer Events 自绘拖影实现以上三种拖拽（Electron 旧版仍走原生 HTML5 拖放），拖到时间线会按落点位置/轨道添加片段并弹提示，双击卡片添加照常可用。

## 功能特性（v2.0.2，沿用并包含 v1.3.0 全部能力）

### 剪辑核心
- **多轨时间线**：V2 / V1 视频轨 + A1 / A2 音频轨；拖拽移动、边缘裁剪、分割（`Ctrl+K`）、复制（`Ctrl+D`）、波纹删除、分离音频、定格、磁吸对齐、缩放（`+` / `-`）
- **片段转场（v1.3 新增）**：同一轨首尾相接的两个片段之间可加 **叠化 / 黑场 / 擦除（四向）**；转场标记在接缝处，支持单击选中、右键一键切换；叠化/擦除会用片段入点前 / 出点后的多余素材（pre-roll 优先、post-roll 兜底，不够就自动缩短），黑场不需要余量；音频同步交叉淡化；时间线总时长不变
- **红线拖拽自动滚动（v1.3 新增）**：按住红线拖到时间线左右边缘时，下面的轨道自动跟着横向滚动，越靠边滚得越快，长片段一口气拖到底；松手即停
- **4K 实时预览**：无代理、实时解码；预览画质可在 原始 / 1/2 / 1/4 间切换（不影响导出），显示实时帧率 / 丢帧 / 分辨率
- **调色**：曝光、对比度、饱和度、色温、色调、滤镜预设，可复制 / 粘贴调色
- **变速**：片段 0.25× ~ 4×，音频同步
- **文字与纯色**：多种标题样式，位置、字号、颜色、底框、字体可调；文字图层与视频同轨参与转场
- **画面与音频**：淡入淡出（音频支持 线性/平滑/指数 曲线）、音量、静音、音频均衡预设（6 种）、低切 90Hz、人声隔离（FFT 降噪）、片段倒放（带反向缓存）
- **视频示波器**：波形 / RGB Parade / 矢量图；响应式读取当前预览帧
- **标记点 Markers、入出点 In/Out、选段导出、轨道独奏 Solo**

### 字幕与 AI
- **自动字幕**：一键识别全部素材；字幕随裁剪、分割、移动、变速实时跟随；可逐句改错别字、调字号/颜色/底框/位置；导出自动烧录（ASS）。**离线版**用本机 whisper.cpp + ggml-base 模型，完全离线；**在线版**在字幕面板「云端语音识别设置」填 Base URL / 模型 / API Key（存本机 `%APPDATA%\Editroom\asr-cloud.json`），调用 OpenAI 兼容 `/audio/transcriptions` 接口
- **对白搜索**：媒体库搜索框同时搜素材名和对白内容，命中可跳转或自动上轨
- **AI 剪辑 · Magic**：本地离线引擎支持「去掉静音 / 剪成 N 秒 / 变速 / 调色预设 / 淡入淡出 / 竖屏横屏方屏 / 片头标题 / 按音乐节拍卡点 / 自动生成字幕 / 调音量静音」等自然语言指令，整次只记一步撤销；可选接入 OpenAI 兼容大模型（Base URL / API Key / 模型名只存本机 localStorage）

### 媒体库与导出
- **媒体库**：卡片右键菜单（加到时间线末尾 / 播放头、移动到分类、调整顺序、重命名、保存素材副本、在文件夹中显示、复制路径、素材信息、从库删除可撤销）；分类标签筛选、拖拽归类、新建 / 重命名 / 删除分类、导出台账
- **导出**：H.264 / H.265、分辨率预设、帧率、码率 / CRF、AAC 音频、响度标准化、自动均衡音量（`dynaudnorm`）、入出点选区导出；支持进度显示、取消、完成后打开所在文件夹
- **工程管理**：项目自动保存与恢复、撤销 / 重做、`.erproj` 工程读写；导入 4K 素材自动按项目分辨率预览

> 详细用法、逐版本更新内容、与 Mac 原版的差异清单见 **[docs/使用说明.md](docs/使用说明.md)**。

---

## 下载与使用

到 Releases 页面下载 v2.0.2 的两个免安装绿色压缩包，按需二选一：

- **离线版（推荐大多数人）**：`Editroom-Windows-x64-Offline-v2.0.2.zip`（**211.05MB**）→ 解压后双击文件夹里的 `Editroom.exe`
- **在线版（小体积 / 自带语音 API）**：`Editroom-Windows-x64-Online-v2.0.2.zip`（**82.48MB**）→ 解压后双击 `Editroom.exe`，首次用自动字幕时在顶部「字幕」→「云端语音识别设置」填接口地址、模型名和 API Key

历史版本：v2.0.1 的 Tauri 绿色包与 v1.3.0 的 Electron 包（`Editroom-Windows-x64.zip`，363.77MB）仍保留在 Releases。

- 也可以从源码直接构建（见下一节）。
- **换电脑 / 首次运行须知**：
  - 仅支持 **Windows 10 / 11 64 位**；不支持 Win7、32 位、ARM。System WebView2 运行时 Windows 10/11 一般已自带，若窗口打不开请安装 [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。
  - 整个解压出来的文件夹必须完整保留（`bin\ffmpeg.exe`、`bin\ffprobe.exe` 是必需项；离线版还需要 `whisper\` 子目录），**不能只拷 `Editroom.exe`**。
  - 离线版首次使用"语音识别字幕"时，程序会把 `whisper\` 里的运行时和模型自动复制到 `C:\Users\Public\Editroom\asr`（约 148MB，之后复用），需要该目录可写；如果公共目录不可用，可设环境变量 `PUBLIC` 指向纯英文目录（如 `D:\Public`）。
  - 在线版不附带 whisper 的 144MB 运行时/模型，不需要这一步；它只会在你点识别时把音频发到你配置的接口地址。
  - 程序未做代码签名，首次运行 Windows SmartScreen 可能提示"已保护你的电脑"→「更多信息」→「仍要运行」；个别杀软可能误报，请自行判断。
  - 缓存（缩略图、波形、倒放缓存）、云端识别配置和 AI 剪辑配置保存在当前用户的 `%APPDATA%\Editroom`（即 `D:\AppData\Roaming\Editroom` 一类路径），换电脑互不影响；卸载直接删除文件夹即可，没有注册表项、没有后台服务。

---

## 从源码构建（v2.0.2 · Tauri 2 + Rust）

需要 **Rust 1.80+（stable，MSVC 工具链 + Visual Studio Build Tools C++）**；运行界面逻辑和 `render-core.js` 生成脚本时还需要 **Node.js 20+（64 位）**。不再需要安装 Electron。

```bash
git clone https://github.com/haochihc/Editroom-Windows.git Editroom-Windows
cd Editroom-Windows

# 1) 由 Electron 版渲染逻辑生成前后端共用的「算 FFmpeg 参数」模块（改过 src/main/render.js 后重跑）
node scripts\gen-render-core.js

# 2) 编译 Rust 壳（产物 src-tauri\target\release\editroom.exe）
cd src-tauri
cargo build --release                    # 离线版（默认，无 feature）
cargo build --release --features online  # 在线版（--features online）
```

> 不用装 tauri-cli，也不用 `npm install`；`tauri.conf.json` 里 `frontendDist` 直接指向上层 `src/`，窗口加载 `renderer/index.html`。Rust 默认走 crates.io，国内可自行配镜像（开发机用的是 rsproxy）。

编译完成后按下面结构放好外部二进制即可绿色运行：

```
Editroom-Offline-v2.0.2\        Editroom-Online-v2.0.2\
├── Editroom.exe                ├── Editroom.exe
├── bin\ffmpeg.exe              ├── bin\ffmpeg.exe
├── bin\ffprobe.exe             ├── bin\ffprobe.exe
└── whisper\                    └── （无需 whisper）
    ├── whisper-cli.exe
    ├── whisper.dll / ggml*.dll / SDL2.dll
    └── models\ggml-base.bin
```

外部二进制来源（体积大，因此没有放进 git 仓库）：

1. **FFmpeg / ffprobe**：放到仓库根的 `bin\ffmpeg.exe` 与 `bin\ffprobe.exe`，打包时拷进发行目录的 `bin\`。开发时用的是 [gyan.dev](https://www.gyan.dev/ffmpeg/builds/) 的 **FFmpeg 9.1 essentials** 构建（Windows 64 位），已包含 `xfade / fade / afade / atempo / areverse / reverse / afftdn / dynaudnorm / highpass / loudnorm / eq / colorbalance / silenceremove / amix / sidechaincompress` 等滤镜。
2. **语音识别运行时（仅离线版需要）**：放在 `whisper\` 下（开发时从同级 `..\tools\whisper\bin\Release\` 和 `..\tools\whisper\models\` 拷入，扁平放或 `whisper\bin\Release\...` 嵌套放都能被自动识别）。
   - `whisper-cli.exe` + 同目录 `ggml*.dll`、`SDL2.dll`、`whisper.dll`（whisper.cpp v1.7.6，可自行编译或用官方 release）
   - `models\ggml-base.bin`（OpenAI Whisper base 多语言模型，约 141MB）
3. 应用图标：已随仓库提供（`src-tauri\icons\`，PNG 32/128/256/512 + 多尺寸 `icon.ico`，由 `tauri.conf.json` 的 `bundle.icon` 引用）；旧的 `assets\icon.ico` 仅 Electron 旧版打包用。

开发模式运行（不打包）：`src-tauri\target\debug\editroom.exe` 会从自身目录向上查找 `bin\` 和 `../tools/whisper\`，所以直接在仓库里 `cargo run` 也能用。

> 旧的 Electron v1.3 主进程脚本与打包脚本已清理；`src/main/render.js` 仍作为导出参数计算的单一来源保留，由 `scripts/gen-render-core.js` 生成前端使用的 `render-core.js`。

---

## 测试

仓库自带 Node 测试脚本与 Tauri 自动化回归脚本（测试素材生成/输出写到同级 `..\fixtures\`、`..\test-output\`）：

```bash
# Electron 旧版渲染器 / 主进程模块回归（仍保留，验证渲染参数逐字节一致）
node scripts\test-export.js               # 渲染器集成测试：生成素材 → 构建工程 → 真实导出 → 抽帧/像素/音量校验
node scripts\test-features.js             # 主进程模块：静音/节拍/中英 ASR/字幕推导/ASS/烧录导出
node scripts\test-mac-parity.js           # Mac 对齐模块：独奏/淡化曲线/均衡低切/人声隔离/倒放/选段导出/自动均衡
node scripts\test-transitions.js          # 转场：resolve/余量/叠化/黑场/擦除/链式/音频交叉淡化 + 真实导出抽帧验色（43 项）
node scripts\tauri-e2e-offline.js         # 调试版冒烟入口，配合 EDITROOM_AUTOTEST_SCRIPT 注入使用
```

Tauri 版自动化回归（把脚本通过环境变量注入 WebView，跑完把 JSON 结果写到 `EDITROOM_AUTOTEST_OUT` 再退出）：

```powershell
# 离线版 v2.0.2：19 项全过（新增定格缓存复用检查；probe/缩略图/胶片条/预览播放/示波器读像素/静音/节拍/离线 whisper 英文识别/字幕烧录导出/进度事件/倒放/剪贴板/默认导出路径）
$env:EDITROOM_AUTOTEST_SCRIPT = "$PWD\scripts\tauri-e2e-offline.js"
$env:EDITROOM_AUTOTEST_OUT    = "$PWD\..\test-output\e2e-offline-release.json"
Start-Process .\Editroom.exe -WorkingDirectory . -Wait

# 在线版：8 项全过（无配置提示 / 云端设置 UI / 配置读写 / mock 云端识别中文 2 段 / 进度 / 401 提示 / 字幕烧录导出）
node scripts\tauri-e2e-mock-asr.js 18099   # 另开窗口启动本地 mock ASR（OpenAI 兼容 /v1/audio/transcriptions）
$env:EDITROOM_AUTOTEST_SCRIPT = "$PWD\scripts\tauri-e2e-online.js"
$env:EDITROOM_AUTOTEST_OUT    = "$PWD\..\test-output\e2e-online-release.json"
Start-Process .\Editroom.exe -WorkingDirectory . -Wait
```

另外 `src/renderer/js/render-core.js` 由 `scripts/gen-render-core.js` 从 `src/main/render.js` 自动生成，Rust 版与 Electron 版的导出参数经对比脚本校验过 **81 个参数逐字节一致**。

---

## 目录结构

```
editroom-win\
├── package.json                 # 版本 2.0.2；只保留 Node 测试脚本
├── assets\                      # Electron 旧版图标（二进制，仓库中省略）
├── bin\                         # 内置 ffmpeg.exe / ffprobe.exe（二进制，仓库中省略）
├── docs\
│   └── 使用说明.md               # 完整使用说明（v2.0.2）
├── scripts\
│   ├── gen-render-core.js       # 从 src/main/render.js 生成 render-core.js
│   ├── tauri-e2e-offline.js     # Tauri 离线版功能回归脚本
│   ├── tauri-e2e-online.js      # Tauri 在线版功能回归脚本
│   ├── tauri-e2e-mock-asr.js    # 本地 mock 云端 ASR（测试用）
│   └── test-*.js                # 模块/导出/转场/对齐回归（Node）
├── src-tauri\                   # ★ v2.0.2 Tauri 2 / Rust 后端
│   ├── Cargo.toml               # 单 crate editroom 2.0.2，feature `online`
│   ├── tauri.conf.json          # 窗口（无边框自绘标题栏）/ frontendDist ../src / 图标
│   ├── capabilities\default.json
│   ├── icons\                   # 应用图标（PNG 32/128/256/512 + icon.ico）
│   └── src\
│       ├── main.rs              # 入口（windows_subsystem 无黑窗）
│       ├── lib.rs               # 全部 cmd_* IPC 命令 + 资源定位 + 自动测试钩子
│       ├── server.rs            # 本地媒体 HTTP 服务（127.0.0.1 随机端口，Range + CORS）
│       ├── media.rs             # ffprobe 元数据、缩略图/胶片条/波形/抽帧/倒放缓存
│       ├── audio.rs             # 静音检测、节拍检测（原算法 1:1 移植）
│       ├── asr.rs               # 离线 whisper.cpp / 在线 OpenAI 兼容 /audio/transcriptions
│       ├── magic.rs             # AI 剪辑 Magic（本地引擎 + 可选大模型）
│       ├── export.rs            # FFmpeg 导出执行、进度事件、取消
│       └── util.rs
└── src\
    ├── index.html               # 重定向兜底
    ├── main\                    # 【旧】Electron 主进程（v1.3；render.js 仍作为 render-core 的生成源）
    ├── renderer\
    │   ├── index.html / styles.css
    │   ├── tauri-shim.js        # ★ 把原 window.api 全量桥接到 Tauri IPC / 本地媒体 HTTP
    │   └── js\                  # app / state / timeline / preview / library / inspector / export /
    │                            # captions / magic / scopes / ui-kit / util / icons / render-core
    └── shared\
        ├── captions.js          # 字幕核心（主进程与渲染层共用）
        └── transitions.js       # 转场核心（主进程与渲染层共用）
```

---

## 技术栈与许可

- **桌面壳 / 后端**：[Tauri 2](https://tauri.app/)（Apache-2.0 / MIT）+ Rust（MIT/Apache-2.0），WebView 使用系统自带 Microsoft Edge WebView2
- **界面**：原生 HTML / CSS / JavaScript（无前端框架），沿用 v1.x 的界面与交互
- **音视频处理**：[FFmpeg](https://ffmpeg.org/) 9.1（独立可执行文件，未修改；按 FFmpeg 自身许可分发，发行包内保留其许可文件）
- **语音识别（仅离线版）**：[whisper.cpp](https://github.com/ggerganov/whisper.cpp)（MIT）+ OpenAI Whisper `ggml-base` 模型（MIT）
- **旧版（v1.3.0）**：Electron 45.8.2（MIT），源码保留在仓库 `src/main/` 供对照与参数生成，发行包不再使用
- **本项目源码**：[MIT License](LICENSE)（含上游 Editroom 的 MIT 版权声明）

## 致谢

- 感谢 [Robbie Tilton / Wonder Assembly LLC](https://github.com/robbietilton/Editroom) 开源 **Editroom for Mac**，本项目的界面设计、交互逻辑与功能规划均源自对它的学习与参考。
- 感谢 FFmpeg、whisper.cpp、Tauri、Electron 及所有开源社区的作者。

—— 本项目为个人非官方二创作品，详见 **[二创声明.md](二创声明.md)** 与 **[DISCLAIMER.md](DISCLAIMER.md)**。