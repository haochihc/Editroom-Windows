# Editroom for Windows（非官方 Windows 二创版）

[![Version](https://img.shields.io/badge/version-1.3.0-green)]() [![Platform](https://img.shields.io/badge/platform-Windows%20x64-blue)]() [![Engine](https://img.shields.io/badge/Electron-45.8.2-47848F)]() [![License](https://img.shields.io/badge/license-MIT-yellow)]()

轻量、本地离线的 Windows 视频剪辑器。界面布局与操作逻辑参考 macOS 开源剪辑软件 **[Editroom](https://github.com/robbietilton/Editroom)**（Swift 原生应用），本项目用 **Electron + 原生 HTML/CSS/JS + 内置 FFmpeg 9.1** 在 Windows 上独立重写实现，全部离线处理，不依赖全局 Python / Node 运行环境，免安装、解压即用。

> **⚠️ 先看这里**
> - 本项目是**非官方二创 / 社区移植**，与 Editroom 原作者（Wonder Assembly LLC）**没有任何关联、合作或背书关系**，不是官方的 Windows 版本。完整说明见 **[二创声明.md](二创声明.md)**。
> - 本软件按 MIT 协议"现状"提供，不承担任何明示或默示担保；使用前请阅读 **[DISCLAIMER.md](DISCLAIMER.md)**（免责声明）。
> - 永久免费开源，**禁止倒卖**，禁止拿来冒充官方发布或收费分发。

---

## 功能特性（v1.3.0）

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
- **自动字幕（本地离线）**：whisper.cpp + ggml-base 多语言模型，一键识别全部素材；字幕随裁剪、分割、移动、变速实时跟随；可逐句改错别字、调字号/颜色/底框/位置；导出自动烧录（ASS）
- **对白搜索**：媒体库搜索框同时搜素材名和对白内容，命中可跳转或自动上轨
- **AI 剪辑 · Magic**：本地离线引擎支持「去掉静音 / 剪成 N 秒 / 变速 / 调色预设 / 淡入淡出 / 竖屏横屏方屏 / 片头标题 / 按音乐节拍卡点 / 自动生成字幕 / 调音量静音」等自然语言指令，整次只记一步撤销；可选接入 OpenAI 兼容大模型（Base URL / API Key / 模型名只存本机 localStorage）

### 媒体库与导出
- **媒体库**：卡片右键菜单（加到时间线末尾 / 播放头、移动到分类、调整顺序、重命名、保存素材副本、在文件夹中显示、复制路径、素材信息、从库删除可撤销）；分类标签筛选、拖拽归类、新建 / 重命名 / 删除分类、导出台账
- **导出**：H.264 / H.265、分辨率预设、帧率、码率 / CRF、AAC 音频、响度标准化、自动均衡音量（`dynaudnorm`）、入出点选区导出；支持进度显示、取消、完成后打开所在文件夹
- **工程管理**：项目自动保存与恢复、撤销 / 重做、`.erproj` 工程读写；导入 4K 素材自动按项目分辨率预览

> 详细用法、逐版本更新内容、与 Mac 原版的差异清单见 **[docs/使用说明.md](docs/使用说明.md)**。

---

## 下载与使用

- 免安装绿色版：解压 `Editroom-Windows-x64.zip` 后双击 `Editroom-win32-x64\Editroom.exe` 即可（发行包体积较大，可按下文自行构建，或留意仓库的 Releases 页面）。
- 也可以从源码直接运行（见下一节）。
- **换电脑 / 首次运行须知**：
  - 仅支持 **Windows 10 / 11 64 位**；不支持 Win7、32 位、ARM。
  - 整个 `Editroom-win32-x64` 文件夹必须完整保留（内置 FFmpeg、语音识别运行时和模型都在 `resources\` 里），不能只拷 exe。
  - 首次使用"语音识别字幕"时，程序会把模型和运行时自动复制到 `C:\Users\Public\Editroom\asr`（约 150MB，之后复用），需要该目录可写；如果公共目录不可用，可设环境变量 `PUBLIC` 指向纯英文目录（如 `D:\Public`）。
  - 程序未做代码签名，首次运行 Windows SmartScreen 可能提示"已保护你的电脑"→「更多信息」→「仍要运行」；个别杀软可能误报，请自行判断。
  - 缓存（缩略图、波形、倒放缓存）和设置保存在当前用户的 `AppData` 目录，换电脑互不影响；卸载直接删除文件夹即可，没有注册表项、没有后台服务。

---

## 从源码构建

需要 **Node.js 20+（64 位）** 和 npm。

```bash
git clone https://github.com/haochihc/Editroom-Windows.git Editroom-Windows
cd Editroom-Windows
npm install
npm start        # 直接启动开发版（需要本机有 FFmpeg 二进制，见下）
```

打包成独立目录版（`npm run package`）需要准备两样**体积很大的二进制资源**（因此没有放进 git 仓库）：

1. **FFmpeg / ffprobe**：放到 `bin\ffmpeg.exe` 与 `bin\ffprobe.exe`
   - 本项目开发时用的是 [gyan.dev](https://www.gyan.dev/ffmpeg/builds/) 的 **FFmpeg 9.1 essentials** 构建（Windows 64 位）。需要包含 `xfade / fade / afade / atempo / areverse / reverse / afftdn / dynaudnorm / highpass / loudnorm / eq / colorbalance / silenceremove / amix / sidechaincompress` 等滤镜（essentials 版即已包含）。
2. **语音识别运行时（whisper.cpp）**：放到仓库同级目录 `..\tools\whisper\`
   - `bin\Release\whisper-cli.exe` + 同目录的 `ggml*.dll`、`SDL2.dll`、`whisper.dll`（whisper.cpp v1.7.6，可自行编译或用官方 release）
   - `models\ggml-base.bin`（OpenAI Whisper base 多语言模型，约 148MB）
3. 应用图标：`assets\icon.ico`（可选，缺省时打包会退回 Electron 默认图标）

目录约定（`build.js` 按此相对路径读取）：

```
<任意工作目录>\
├── Editroom-Windows\   ← 本仓库（工程根）
│   ├── src\ scripts\ docs\ assets\ package.json ...
│   └── bin\ffmpeg.exe, bin\ffprobe.exe   ← 自行准备
├── tools\whisper\      ← 自行准备（whisper-cli.exe + models\ggml-base.bin）
└── outputs\            ← 打包输出（自动生成）：outputs\Editroom-win32-x64\Editroom.exe
```

```bash
npm run package   # 产物输出到 ..\..\outputs\Editroom-win32-x64\，并把 docs\使用说明.md 一并拷入
```

---

## 测试

仓库自带 4 个 Node 测试脚本（测试素材由脚本自动生成或自备，输出写到同级 `..\fixtures\`、`..\test-output\`）：

```bash
node scripts\test-export.js       # 渲染器集成测试：生成素材 → 构建工程 → 真实导出 → 抽帧/像素/音量校验
node scripts\test-features.js     # 主进程模块：静音/节拍/中英 ASR/字幕推导/ASS/烧录导出
node scripts\test-mac-parity.js   # Mac 对齐模块：独奏/淡化曲线/均衡低切/人声隔离/倒放/选段导出/自动均衡
node scripts\test-transitions.js  # 转场：resolve/余量/叠化/黑场/擦除/链式/音频交叉淡化 + 真实导出抽帧验色（43 项）
```

---

## 目录结构

```
editroom-win\
├── package.json                 # 名称/版本/依赖（electron ^45.8.2、@electron/packager ^20.3.1）
├── assets\                      # 图标（二进制，仓库中省略）
├── bin\                         # 内置 ffmpeg.exe / ffprobe.exe（二进制，仓库中省略）
├── docs\
│   └── 使用说明.md               # 完整使用说明（v1.3.0）
├── scripts\
│   ├── build.js                 # @electron/packager 打包脚本
│   ├── test-export.js
│   ├── test-features.js
│   ├── test-mac-parity.js
│   └── test-transitions.js
└── src\
    ├── main\                    # Electron 主进程
    │   ├── main.js              # 窗口 / 单实例锁 / IPC / 缓存目录 / 倒放缓存
    │   ├── preload.js           # contextBridge 暴露 window.api
    │   ├── media.js             # ffprobe 元数据 + 缩略图/胶片条/波形/抽帧（带缓存）
    │   ├── render.js            # FFmpeg 渲染器：项目 JSON → filter_complex → 导出（含 xfade 转场链）
    │   ├── asr.js               # 本地语音识别（whisper.cpp 运行时 + ggml-base 模型）
    │   ├── audio.js             # 静音检测、节拍检测（卡点）
    │   └── magic.js             # AI 剪辑：自然语言 → 剪辑计划（本地引擎 + 可选 OpenAI 兼容接口）
    ├── renderer\                # 渲染进程
    │   ├── index.html / styles.css
    │   └── js\                  # app / state / timeline / preview / library / inspector / export /
    │                            # captions / magic / scopes / ui-kit / util / icons
    └── shared\
        ├── captions.js          # 字幕核心（主进程与渲染层共用）
        └── transitions.js       # 转场核心（主进程与渲染层共用）
```

---

## 技术栈与许可

- **界面/运行时**：[Electron](https://www.electronjs.org/) 45.8.2（MIT）
- **音视频处理**：[FFmpeg](https://ffmpeg.org/) 9.1（独立可执行文件，未修改；按 FFmpeg 自身许可分发，发行包内保留其许可文件）
- **语音识别**：[whisper.cpp](https://github.com/ggerganov/whisper.cpp)（MIT）+ OpenAI Whisper `ggml-base` 模型（MIT）
- **本项目源码**：[MIT License](LICENSE)（含上游 Editroom 的 MIT 版权声明）

## 致谢

- 感谢 [Robbie Tilton / Wonder Assembly LLC](https://github.com/robbietilton/Editroom) 开源 **Editroom for Mac**，本项目的界面设计、交互逻辑与功能规划均源自对它的学习与参考。
- 感谢 FFmpeg、whisper.cpp、Electron 及所有开源社区的作者。

—— 本项目为个人非官方二创作品，详见 **[二创声明.md](二创声明.md)** 与 **[DISCLAIMER.md](DISCLAIMER.md)**。