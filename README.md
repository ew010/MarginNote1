# MarginNote Lite

MarginNote Lite 是一套跨平台的**本地优先 PDF 阅读、摘录、脑图与翻译工具**：Android、Windows、macOS 共用同一套离线前端资源与同一套按书存储的数据格式。PDF 只登记原文件路径（**只存引用，不复制副本**），书库、笔记、涂鸦、脑图与导出文件全部保存在本机。

当前版本：**v3.6**（Android `versionCode = 9`）。

| 平台 | 安装包 | 核心容器 | 内置离线 OCR | 内置 MinerU |
| --- | --- | --- | --- | --- |
| Android | `MarginNote-v3.6.apk` | WebView + `127.0.0.1` 静态/Range 服务 + JS Bridge | PaddleOCR PP-OCRv4（ONNX Runtime Web / WASM） | 不支持 |
| Windows x64 | `MarginNote-3.6-windows-x64-full.zip`（完整版，约 1.7 GB 压缩包 / 2.2 GB 解压）<br>`MarginNote-3.6-windows-x64-lite.zip`（轻量版，约 35 MB） | Go 单文件启动器 + 内嵌 `webassets` + Edge/Chrome `--app` 窗口 | 同 Android | 完整版内置 MinerU 4.5.7 + Python 3.12.10 + basic/standard 模型 |
| macOS Universal | `MarginNote-3.6-macos-universal.zip` | 同一 Go 工程交叉编译 arm64 + amd64 Fat Mach-O + Chrome/Edge `--app` 窗口 | 同 Android | 不含内置运行时，可配置外部 MinerU |
| 普通浏览器 | 打开 `MarginNoteAndroid/app/src/main/assets/index.html` | 静态页面 + IndexedDB | 同 Android | 不支持 |

> 下载与自动构建见 [GitHub Releases](https://github.com/ew010/MarginNote1/releases) 与 [Actions](https://github.com/ew010/MarginNote1/actions)。

---

## 目录

- [核心特性](#核心特性)
- [快速开始](#快速开始)
- [界面与操作](#界面与操作)
- [圈选、OCR 与截图翻译](#圈选ocr-与截图翻译)
- [PDF 转 Markdown 与 MinerU](#pdf-转-markdown-与-mineru)
- [书架与数据可靠性](#书架与数据可靠性)
- [平台架构](#平台架构)
- [目录结构](#目录结构)
- [本地构建](#本地构建)
- [GitHub Actions 与发布](#github-actions-与发布)
- [API 与 JS Bridge 参考](#api-与-js-bridge-参考)
- [常见问题与限制](#常见问题与限制)

---

## 核心特性

1. **书架与目录**：横排书架、目录分组、按目录筛选、重命名/移动/删除书籍，自动记忆上次阅读的书与页码。
2. **流式 PDF 阅读**：`pdf.js` + CMap 字体映射；本地 HTTP 服务完整支持 `Range: bytes=...` / `206` / `416` / `HEAD`，1 GB / 千页级 PDF 按需分片读取，不会整份加载进内存。
3. **圈选摘录、涂鸦、橡皮擦、浏览模式**：桌面鼠标与移动端触屏手势适配；放大后滑动采用低清预览 → 停止后高清升级、按需分配涂鸦 canvas，减少掉帧。
4. **图文混排脑图**：节点支持文字、多图、截图粘贴、父子连线、拖拽改父级、缩放/平移、插图放大与「定位到第 N 页」；脑图布局按 DOM 实测高度两遍排版，避免多图节点重叠。
5. **本地离线 PaddleOCR**：PP-OCRv4 det/rec 模型与字典随包分发，推理在 Web Worker 中执行，不依赖 WebGL、不联网。
6. **多引擎截图翻译**：目标语言固定为中文；提供 谷歌、微软、百度、有道、DeepL、DeepLX、OpenAI 兼容 AI 大模型共 7 类文本翻译服务，AI 内置 17 个服务商预设。
7. **数字 PDF → Markdown**：纯本地 `pdf2md.js` 解析文字层，处理多页/多栏/折行/行距/标题/列表/表格/代码块/康熙部首等；Windows 完整版可选用内置 MinerU 做复杂版面高精度解析。
8. **跨端数据通用**：Android / Windows / macOS / 浏览器共享 `library.json` + `data/<id>.json` 结构与导出格式；导入不复制 PDF，只保留原文件引用。
9. **本地导出**：摘录 HTML、JSON、脑图 PDF / Markdown、翻译截图等，Android 写入 `下载/MarginNote/`，桌面端写入数据目录 `exports/`。

---

## 快速开始

### Android

1. 安装 `MarginNote-v3.6.apk`（已用仓库内演示 keystore 签名，可直接安装）。
2. 首次启动进入书架空态，点「导入 PDF」通过系统文件选择器多选 PDF，或把 PDF 从其它应用「用 MarginNote 打开」。
3. 原 PDF 保持原位；应用只保存 `content://` 持久化读权限引用。原文件被移动/删除后需要重新导入，已有笔记不受影响。

### Windows

1. 解压 `MarginNote-3.6-windows-x64-full.zip`（或轻量版），双击 `MarginNote.exe`。若出现「Windows 已保护你的电脑」，选「更多信息 → 仍要运行」。
2. 首次打开进入书架 →「导入 PDF」弹出 Win32 多选文件框；也可把 PDF 拖到 exe 图标上，或执行 `MarginNote.exe "D:\书\xxx.pdf"`。
3. 程序只监听 `127.0.0.1` 并用系统 Edge/Chrome 的 `--app` 模式打开独立窗口；关闭窗口后启动器自动退出。
4. 完整版解压后 `MarginNote.exe` 同级自带 `mineru-runtime/`，无需安装 Python 或下载模型即可使用 MinerU 高精度解析。

### macOS

1. 解压并把 `MarginNote.app` 拖到「应用程序」。首次打开需在 Finder 中**右键 → 打开 → 打开**；若提示已损坏，执行：
   ```bash
   xattr -dr com.apple.quarantine /Applications/MarginNote.app
   ```
2. 「导入 PDF」通过 `osascript choose file` 选择本地文件；也可用命令行登记并打开：
   ```bash
   open -a MarginNote --args "/路径/xxx.pdf"
   ```
3. 使用已安装的 Chrome / Edge / Chromium / Brave 打开独立 `--app` 窗口；都没有时回退系统默认浏览器。

### 浏览器（开发/体验）

直接用 Chromium 系浏览器打开 `MarginNoteAndroid/app/src/main/assets/index.html`。书架数据存于 IndexedDB；无法调用原生文件选择框与本机 HTTP 代理转发，部分能力受限。

---

## 界面与操作

### 桌面三栏

- **左：PDF 阅读区**。工具栏包括打开 PDF、示例 PDF、圈选摘录、涂鸦、橡皮擦、浏览模式、画笔粗细、颜色、自动 OCR 开关、截图翻译。
- **右：摘录卡片 / 思维导图**。摘录卡片可编辑标题、注释、内嵌图片、OCR 文本；脑图可从摘录生成并插图。
- **顶：书架、导出摘录 HTML、导出 JSON、导入 JSON、右上角「⋯」更多菜单**。翻译服务设置、PDF 转 Markdown、MinerU 设置均位于右上角「⋯」菜单中。

### 移动端（宽度 ≤ 900px）

移动端使用独立外壳（`css/mobile.css` + `js/mobile.js`），底部标签为「阅读 / 摘录 / 脑图」：

| 场景 | 操作 |
| --- | --- |
| 圈选摘录 | 长按约 0.3 秒后拖动框选；直接滑动 = 正常翻页滚动 |
| 涂鸦 / 橡皮 | 单指直接拖动绘制或擦除 |
| 阅读 | 单指滚动；放大后可上下左右拖动；双指捏合缩放 |
| 脑图 | 单指拖空白处平移；拖动节点改父级；双指缩放；长按节点呼出菜单 |
| 书架 | 横排文件名列表 + 目录 chips + 书籍/目录操作面板 |

### 界面预览

| 空态 | 阅读与圈选 | 摘录卡片 | 脑图 | 工具 | 书架 | 脑图插图 |
| --- | --- | --- | --- | --- | --- | --- |
| ![empty](MarginNoteAndroid/docs/screenshots/01-empty.png) | ![read](MarginNoteAndroid/docs/screenshots/02-read.png) | ![cards](MarginNoteAndroid/docs/screenshots/03-cards.png) | ![mindmap](MarginNoteAndroid/docs/screenshots/04-mindmap.png) | ![tools](MarginNoteAndroid/docs/screenshots/05-tools.png) | ![bookshelf](MarginNoteAndroid/docs/screenshots/06-bookshelf.png) | ![images](MarginNoteAndroid/docs/screenshots/07-mindmap-images.png) |

---

## 圈选、OCR 与截图翻译

> **圈选摘录与截图翻译是两个独立功能**，行为已明确区分。

### 1. 圈选摘录（「圈选摘录」模式）

- 只截取选区高清 JPEG 图像并创建摘录节点，标题为「第 N 页圈选摘录」。
- **圈选阶段不提取 PDF 选区文字层**，也不显示「正在提取选区文字」提示。
- 若单独开启了「自动 OCR」，才会对已截取的图像执行本地 PaddleOCR，并把识别结果写入节点内容；否则保留截图。

### 2. 截图翻译（「截图翻译」模式）

统一路线：**先取原文 → 再调用文本翻译**，目标语言固定为「中文」：

1. 在 PDF 上框选区域，生成高清截图，同时优先读取该区域的 **PDF 文字层**（数字 PDF 免 OCR、零错字）。
2. 若文字层为空（扫描件/图片），在翻译弹窗内用本地离线 **PaddleOCR** 识别，并按句末标点合并断行。
3. 按右上角「⋯ → 翻译服务设置」中选定的引擎调用文本翻译接口；Android 走原生 Bridge，桌面端走 `/__api/translate`，规避 WebView / 浏览器 CORS 限制。
4. 翻译成功后弹窗进入精简视图：**只显示译文**，左上角提供「显示原文 / 隐藏原文」和「复制」（复制当前显示的原文或译文），右上角只有关闭按钮。失败时显示原文、错误原因和重试入口。
5. 「保存截图」可把选区图像保存到下载目录，作为手动兜底。

### 3. 翻译服务

在 Android / 桌面端右上角「⋯ → 翻译服务设置」中切换并「测试翻译」：

| 引擎 | 说明 | 是否需要密钥 |
| --- | --- | --- |
| `google` | `translate.googleapis.com` 文本翻译；桌面端自动识别系统代理（Windows WinHTTP/PAC/注册表；macOS `scutil --proxy`），Android 走系统 VPN | 否 |
| `microsoft` | `edge.microsoft.com/translate/translatetext` 免费接口 | 否 |
| `baidu` | 百度翻译开放平台通用文本翻译，MD5 签名，国内直连 | App ID + 密钥 |
| `youdao` | 有道智云文本翻译 v3，SHA-256 签名，国内直连 | 应用 ID + 密钥 |
| `deepl` | DeepL API Free / Pro，按 Key 是否以 `:fx` 结尾自动选择域名 | API Key |
| `deeplx` | 公共或自建 DeepLX 端点，支持 `{{apiKey}}` 占位符 | 视端点而定 |
| `ai` | OpenAI 兼容 `/chat/completions`；内置 OpenAI、DeepSeek、Gemini、Claude、Grok、OpenRouter、硅基流动、Groq、Mistral、DeepInfra、Together、Perplexity、MiniMax、Moonshot、阿里百炼、火山方舟、Ollama 共 17 个预设及自定义 | 视服务商而定 |

配置保存位置：Android 私有 SharedPreferences；桌面端数据目录 `translate_engine.json`。

### 4. 本地 OCR 与数字 PDF 文字层

- `extractTextFromSelection()` 使用字形完整包围盒与选区求交，按行分组；中文之间不插空格，英文补空格。
- `joinPdfLines()` / `joinOcrLines()` 负责把多行句子合并成自然段落。
- Web Worker 中的 PaddleOCR 使用 `ort.min.js` + `ort-wasm-simd.wasm` + `det.onnx` / `rec.onnx` / `ppocr_keys_v1.txt`，完全离线。

---

## PDF 转 Markdown 与 MinerU

入口：右上角「⋯ → PDF 转 Markdown」。

### 内置纯 JS 引擎（`js/pdf2md.js`）

适用于**数字版 PDF**（有文字层），零依赖、离线、瞬时完成：

- 页眉页脚 / 页码剔除（跨页重复 + 页边小字号检测）
- 正文字号统计与 H1–H4 标题分级（连续同级标题合并）
- 双栏版式识别与按栏阅读顺序重排（含右栏短行归栏）
- 段落与跨行句子合并：中文不插空格、英文补空格、行尾连字符断词修复，按实际行距自适应段落边界
- 跨页 / 跨栏续接：页边界落在句中、标题、列表项时自动合并
- 无序/有序列表（缩进层级与续行）、多列对齐表格转 Markdown 管道表格、等宽字体代码块（按 x 偏移恢复缩进）
- 康熙部首 / CJK 兼容汉字还原为正常汉字
- 中文与英文/数字混排空格保留；多页文档带 `<!-- 第 N 页 -->`

完成后弹窗显示统计与预览，自动保存同名 `.md`，也可手动「保存 .md 文件」或「复制 Markdown」。扫描版/纯图片 PDF 无文字层时会提示改用截图翻译中的本地 OCR，或在桌面端启用 MinerU。

### Windows 内置 MinerU 4.5.7

完整版 Windows 包内的 `mineru-runtime/` 结构：

```text
mineru-runtime/
├─ python/                 嵌入式 Python 3.12.10 + win_amd64 依赖（约 500 MB）
│  ├─ python.exe
│  ├─ python312._pth        python312.zip / . / Lib\site-packages / import site
│  ├─ msvcp140.dll         VC++ 运行库（避免目标机缺少 VC redist）
│  └─ Lib/site-packages/
├─ home/
│  ├─ config.yaml          source: local / onnx / llama-cpp
│  └─ models/              basic + standard 模型（ONNX 小模型 + 1.2B GGUF VLM，约 1.6 GB）
└─ mineru_kit.py           from mineru.kit.main import main; sys.argv[0]="mineru-kit"
```

- 打开 PDF →「⋯ → PDF 转 Markdown」→ 勾选「MinerU 高精度解析」（默认开启），直接调用内置运行时解析复杂版面、公式、表格、扫描件。
- 档位：`auto / flash / basic / standard / advanced`；`auto` 不向 MinerU 4.x 传 `--tier`。
- 独立子进程执行，强制离线环境变量：`MINERU_HOME`、`MINERU_MODEL_SOURCE=local`、`MINERU_MODEL_SMALL_BACKEND=onnx`、`MINERU_MODEL_VLM_ENGINE=llama-cpp`、`HF_HUB_OFFLINE=1`、`PYTHONUTF8=1`。
- 优先级：设置中的外部 `mineru-kit` 路径 → 内置 `mineru-runtime/` → 系统 PATH。解析失败或关闭开关时自动回退 `pdf2md.js`，并自动导出 `.md`。
- 配置保存于数据目录 `mineru.json`；调试时可用环境变量 `MN_MINERU_RUNTIME=<目录>` 指定运行时目录。
- macOS 不含内置运行时，可自行安装外部 MinerU 并填写路径：
  ```bash
  uv venv .venv --python 3.12
  source .venv/bin/activate
  uv pip install -U "mineru>=4.0,<5"
  ```

---

## 书架与数据可靠性

### 只存引用

导入 PDF **不会复制文件到应用数据目录**：`library.json` 中每本书的 `source` 保存原文件路径（Android 为 `content://` URI，桌面端为绝对路径）。删除书籍只清理笔记数据与旧版内部副本，绝不动原 PDF。旧版曾复制进 `books/<id>.pdf` 的副本仅作兼容回退读取。

### 数据目录

| 平台 | 默认目录 | 说明 |
| --- | --- | --- |
| Android | `/data/data/com.marginnote.lite/files/library/` | `library.json`、`data/<id>.json`、`books/<id>.pdf`（仅旧版兼容） |
| Windows | `%LOCALAPPDATA%\MarginNote\` | 另含 `exports/`、`browser/`、`mineru.json`、`translate_engine.json`、`margin-note.log` |
| macOS | `~/Library/Application Support/MarginNote/` | 结构与 Windows 完全相同 |
| 浏览器 | IndexedDB | `kv`（书架）、`pdfs`（Blob）、`data`（笔记） |

核心数据结构：

```jsonc
// library.json
{
  "folders": [{ "id": "folder_...", "name": "教材" }],
  "books": [{
    "id": "book_...", "title": "xxx.pdf", "size": 123456,
    "folderId": "folder_...", "lastOpenedAt": 0,
    "lastPageNum": 12, "pageCount": 300, "noteCount": 8,
    "source": "/absolute/path/xxx.pdf"   // Android 为 content:// URI
  }],
  "lastBookId": "book_..."
}

// data/<id>.json
{
  "version": 2, "updatedAt": 0,
  "notes": [/* 摘录与脑图节点：id,pageNum,rect,title,comment,commentHtml,imageDataUrl,parentId,... */],
  "doodles": { "1": [/* 笔迹点 */] }
}
```

### 保存时机与原子写入

- `library.json` 与 `data/<id>.json` 均采用 **写入 `.tmp` → `rename` 覆盖** 的原子写策略（Android `LibraryStore.writeTextAtomically`，桌面 `writeJSONAtomic`），避免中途崩溃导致 JSON 截断。
- 笔记改动由状态签名轮询 + `syncNoteRichContent` / `updateSelectedNodeField` 立即打脏，约 900 ms 防抖后整份保存；切换书籍、删除当前书、示例 PDF 前先 `flush`。
- `visibilitychange` / `pagehide` 时同步落盘兜底；Android 另有 `saveBookDataSync()` JS Bridge。
- 打开书籍时先 flush 当前书，再重新加载 PDF 与 `/__bookdata/<id>`，恢复 `lastPageNum`，更新最近打开排序。
- 从系统「打开方式」导入时，若已有同名同大小书籍则复用原书与原笔记，避免重复登记。

### 桌面便携模式

在 `MarginNote.exe`（或 `MarginNote.app`）同目录创建空文件 `portable.txt`，或启动时传 `--portable`，数据将写入该目录的 `data/`，适合 U 盘携带。

---

## 平台架构

```mermaid
flowchart LR
  subgraph Assets["共用前端 assets/（唯一功能源）"]
    HTML["index.html + css/ + js/"]
    PDFJS["pdf.js / pdf2md.js"]
    OCR["PaddleOCR ONNX/WASM + Worker"]
  end

  subgraph Android["Android（Java + WebView）"]
    A1["MainActivity.java<br/>SAF / Bridge / 导出"]
    A2["AssetWebServer.java<br/>127.0.0.1 + Range / bookdata"]
    A3["LibraryStore.java<br/>library.json / data/*.json"]
    HTML --> A1 --> A2 --> A3
  end

  subgraph Desktop["Windows / macOS（Go）"]
    G1["main.go + launcher_*.go<br/>端口 / 单实例 / --app 窗口"]
    G2["server.go<br/>本地 HTTP + Range / API"]
    G3["translate_engine.go + proxy.go<br/>7 引擎 / 系统代理"]
    G4["mineru.go<br/>内置/外部 MinerU 任务"]
    HTML -->|go:embed all:webassets| G2
    G1 --> G2 --> G3
    G2 --> G4
  end

  PDF[("原 PDF（只存引用）")]
  A2 -.Range.-> PDF
  G2 -.Range.-> PDF
```

### Android

- 无第三方库：纯 `WebView` + `AssetWebServer` + JS Bridge。
- 页面通过 `http://127.0.0.1:<随机端口>/index.html` 加载，而不是 `file://`，确保 Web Worker、`fetch`、CORS 与 Range 流式读取正常。
- `/__book/<id>.pdf` 通过 `ContentResolver.openInputStream(content://)` 按 Range 跳读；笔记通过 `/__bookdata/<id>` 读写。
- 图片插图由 `pickImages()` 原生选择、EXIF 纠正、限最长边 1280 并压成 JPEG 回传；下载由 `saveFile()` 写入 `下载/MarginNote/`（Android 10+ MediaStore）。
- 返回键按弹窗 → 操作面板 → 书架 → 抽屉 → 阅读页逐级回退。

### Windows / macOS

- 单个 Go 二进制，`//go:embed all:webassets` 内嵌全部前端与模型资源。
- 只监听 `127.0.0.1`，默认从 17650 起自动寻找空闲端口；检测已有实例后直接打开同一服务窗口，不重复启动。
- 浏览器使用独立 `--user-data-dir=<数据目录>\browser`，不污染用户日常浏览器配置；窗口关闭时 `pagehide` 发送 `sendBeacon('/__api/bye')`，服务 2–3 秒内退出；心跳丢失时 20 秒无请求自动退出（默认浏览器回退为 30 分钟）。
- 安全：书籍 ID 严格校验 `[A-Za-z0-9_-]{1,64}` 防路径穿越；导出文件名清洗路径分隔符与 Windows 非法字符；登记路径校验文件存在且文件头包含 `%PDF-`。

---

## 目录结构

```text
MarginNote1/
├─ README.md                                 本文档
├─ .gitignore
├─ .github/workflows/
│  ├─ build.yml                               Android / Windows Lite / macOS / Release 主流程
│  └─ windows-full.yml                        Windows 完整版（内置 MinerU）构建与 Release 上传
├─ MarginNoteAndroid/                         Android 工程 + 共用前端唯一源
│  ├─ app/build.gradle.kts                    版本 3.6 / versionCode 9 / compileSdk 34
│  ├─ app/keystore/marginnote-debug.jks       演示签名（release 复用）
│  └─ app/src/main/
│     ├─ AndroidManifest.xml
│     ├─ java/com/marginnote/lite/
│     │  ├─ MainActivity.java                 WebView、SAF、Bridge、导入导出、返回键
│     │  ├─ AssetWebServer.java               本地 HTTP、Range 流式、bookdata
│     │  └─ LibraryStore.java                 原子写入、书库布局
│     ├─ res/                                  图标与主题
│     └─ assets/                               ★ 三端共用前端唯一源
│        ├─ index.html                         主界面与业务逻辑（翻译/脑图/OCR/PDF→MD）
│        ├─ css/                               library.css / mobile.css / 主样式
│        ├─ js/                                library.js / mobile.js / pdf2md.js / ocr-*.js
│        ├─ libs/                              pdf.js / jspdf / pdf-lib / paddleocr 模型与 wasm
│        └─ cmaps/                             pdf.js CMap
├─ MarginNoteWindows/                         Windows / macOS Go 工程
│  ├─ main.go / server.go / translate_engine.go / proxy.go / mineru.go
│  ├─ launcher_windows.go / pick_windows.go / exec_windows.go
│  ├─ launcher_darwin.go / pick_darwin.go / proxy_sys_darwin.go
│  ├─ launcher_other.go / pick_other.go / exec_other.go
│  ├─ macos/Info.plist / AppIcon.icns / make-icns.py
│  ├─ versioninfo.json / icon.ico / resource_windows_amd64.syso
│  ├─ webassets/                             由 sync-assets.sh 从 Android assets 同步
│  ├─ mineru-requirements.txt                 Windows cp312 依赖精确固定清单（100 项）
│  ├─ sync-assets.sh / build.sh / build-macos.sh
│  └─ README.md                               桌面端补充说明
```

**同步规则**：所有前端功能只在 `MarginNoteAndroid/app/src/main/assets/` 开发；桌面构建前执行 `sync-assets.sh` 复制到 `MarginNoteWindows/webassets/`，再由 `go:embed all:webassets` 打进二进制。前端通过 `window.MNDesktop` 判断运行环境（桌面走本地 HTTP API，Android/浏览器走原生 Bridge 或 IndexedDB）。

---

## 本地构建

### 环境要求

- Android：JDK 17+、Android SDK `platforms;android-34` 与 `build-tools;34.0.0`
- 桌面：Go 1.21+；macOS Fat 二进制还需要 `makefat`
- 完整 MinerU 包：Linux + `uv` + 网络下载 Python embed / win_amd64 wheels / 模型（约 2 GB）

### Android APK

```bash
cd MarginNoteAndroid
export ANDROID_HOME=/path/to/android-sdk
export JAVA_HOME=/path/to/jdk
./gradlew --no-daemon assembleRelease
# 输出：app/build/outputs/apk/release/app-release.apk
```

> `app/keystore/marginnote-debug.jks` 是仓库内演示签名（口令 `marginnote`），正式发布请替换为自有 keystore。

### Windows / macOS 轻量版

```bash
cd MarginNoteWindows
./sync-assets.sh
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags "-H=windowsgui -s -w" -o dist/MarginNote.exe .
# 或打包：cd dist && zip -q MarginNote-3.6-windows-x64-lite.zip MarginNote.exe 使用说明.txt

go install github.com/randall77/makefat@latest
./build-macos.sh
# 输出：dist/MarginNote.app
```

Linux 调试运行：

```bash
cd MarginNoteWindows
go build -o /tmp/mn_desktop . && /tmp/mn_desktop --serve --port 18080 --data /tmp/mndata
```

### 桌面命令行参数

| 参数 | 作用 |
| --- | --- |
| `--portable` | 数据存放在程序同目录 `data/` |
| `--data <目录>` | 指定数据目录 |
| `--port <端口>` | 固定监听端口（默认 17650 起自动找空闲） |
| `--serve` | 只启动本地服务并输出地址，不打开窗口（调试） |

环境变量 `MN_BROWSER` 可指定浏览器路径；`MN_MINERU_RUNTIME` 可覆盖内置 MinerU 运行时目录。

### 重新生成 Windows 内置 MinerU 运行时

```bash
RT=/path/to/mineru-runtime
mkdir -p "$RT/python/Lib/site-packages" "$RT/home"

# 1. Windows 嵌入式 Python 3.12.10
curl -fsSL https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip -o /tmp/py.zip
unzip -q /tmp/py.zip -d "$RT/python"
printf 'python312.zip\n.\nLib\\site-packages\nimport site\n' > "$RT/python/python312._pth"

# 2. 按固定清单安装 win_amd64 依赖（约 500 MB）
uv pip install --target "$RT/python/Lib/site-packages" \
  --python-version 3.12 --python-platform windows \
  -r MarginNoteWindows/mineru-requirements.txt

# 3. 复制 VC++ 运行库
cp "$(find "$RT/python/Lib/site-packages/onnx.libs" -name 'msvcp140-*.dll' | head -1)" "$RT/python/msvcp140.dll"

# 4. 下载 basic + standard 模型（约 1.6 GB）并写入配置与入口
MINERU_HOME="$PWD/.cache/mineru-home" mineru-kit models download --tier standard
cp -a "$MINERU_HOME/models/." "$RT/home/models/"
printf 'model:\n  source: local\n  small_backend: onnx\n  onnx_device: auto\n  vlm:\n    engine: llama-cpp\n' > "$RT/home/config.yaml"
printf '%s\n' 'import sys' 'from mineru.kit.main import main' 'if __name__ == "__main__":' \
  '    sys.argv[0] = "mineru-kit"' '    sys.exit(main())' > "$RT/mineru_kit.py"

# 5. 将 $RT 与 MarginNote.exe 放在同一目录
```

---

## GitHub Actions 与发布

| 工作流 | 触发 | 产物 |
| --- | --- | --- |
| `.github/workflows/build.yml` | `push` 到 `main`/`master`、PR、`v*` 标签、手动触发 | Android APK、Windows 轻量版、macOS Universal；`v*` 标签自动创建 Release，并在其完成后调用完整版工作流 |
| `.github/workflows/windows-full.yml` | `workflow_dispatch`（填已有或待创建的 Release 标签）、被 `build.yml` 调用 | Windows 完整版 ZIP（内置 MinerU 运行时），直接上传到 GitHub Release |

### 1.7 GB 完整包为什么直接传 Release

- Git 单文件硬限制 100 MiB，仓库建议 < 1 GB；
- GitHub Free 的 Actions Artifact 存储仅 **500 MB**，1.7 GB 不能作为 Artifact；
- GitHub Release 单附件上限 **2 GiB**，当前完整 ZIP 约 **1.80 GB**（1,803,456,405 字节），符合条件；
- 工作流用 `actions/cache` 缓存约 1.6 GB 模型（每仓库 10 GB 缓存额度），用 `mineru-requirements.txt` 固定 100 个 win_amd64 依赖版本，Linux 上一次交叉构建。
- 若之后模型增大导致 ZIP ≥ 2 GiB，需要拆分多个 Release 附件，或把 `mineru-runtime` 托管到外部存储（如 Hugging Face / ModelScope / 对象存储）并在应用内按需下载。

### 发布流程

1. 推送 `v3.6` 这类标签，或手动运行工作流向指定 Release 追加资产。
2. `build.yml` 完成 APK / 轻量版 / macOS 并创建 Release。
3. `windows_full` 在 Release 创建后上传 `MarginNote-3.6-windows-x64-full.zip`（若 Release 不存在，`windows-full.yml` 会自动创建）。

---

## API 与 JS Bridge 参考

### 桌面本地 HTTP API

| 路径 | 方法 | 说明 |
| --- | --- | --- |
| `/` | GET | 内嵌前端静态资源（正确 MIME，包括 `.wasm` / `.onnx`） |
| `/__book/<id>.pdf` | GET / HEAD | 按 `library.json` 的 `source` 流式读取原 PDF，完整支持 `Range` / `206` / `416` |
| `/__bookdata/<id>` | GET / POST | 读取/原子写入每本书的摘录、脑图、涂鸦 JSON |
| `/__api/library` | GET / POST | 书架元数据（目录、书籍、上次打开） |
| `/__api/pick` | POST | 弹出系统多选 PDF 文件框，只登记引用 |
| `/__api/import?path=...` | POST | 登记本地绝对路径引用（校验 PDF 头） |
| `/__api/book/<id>` | DELETE | 删除笔记数据与旧版副本，不动原 PDF |
| `/__api/export` | POST | 将导出的 HTML / JSON / PDF 写入 `exports/` |
| `/__api/translate` | POST | 文本翻译（按配置分流 7 引擎）或兼容图片翻译 |
| `/__api/translate/engine` | GET / POST | 读取/保存翻译服务配置 |
| `/__api/translate/engine/test` | POST | 试译校验当前引擎配置 |
| `/__api/proxy` / `/__api/proxy/test` | GET/POST | 代理诊断（桌面端） |
| `/__api/mineru` | GET / POST | MinerU 检测与配置 |
| `/__api/mineru/test` | POST | MinerU 可用性检测 |
| `/__api/mineru/job` | POST / GET | 启动/轮询后台 MinerU 解析任务 |
| `/__api/ping` / `/__api/bye` | GET / POST | 页面心跳与退出告别 |

### Android JS Bridge（`window.AndroidApp`）

| 方法 | 说明 |
| --- | --- |
| `isNative()` / `getVersion()` | 环境识别与版本 |
| `libraryGet()` / `librarySave(json)` | 书架元数据读写 |
| `deleteBookFiles(id)` / `getBookUrl(id)` | 删除笔记数据 / 获取 `/__book/<id>.pdf` |
| `saveBookDataSync(id, json)` | 同步落盘兜底 |
| `importPdfs(folderId)` / `pickPdf()` / `takePendingImports()` / `ackPendingImports(seq)` | SAF 多选导入与系统「打开 PDF」 |
| `pickImages(requestId)` | 原生图片多选 + 压缩回传 |
| `saveFile(name, base64, mime)` | 写入 `下载/MarginNote/` |
| `translateText(q, sl, tl)` | 按已保存引擎执行文本翻译 |
| `getTranslateEngineConfig()` / `setTranslateEngineConfig(raw)` / `testTranslateEngine()` | 翻译服务配置与测试 |
| `getTranslateProxy()` / `setTranslateProxy(raw)` / `testTranslateProxy()` | 代理配置与测试（保留兼容） |
| `translateImage(imageDataUrl, tl)` | 图片翻译兼容入口 |
| `toast(msg)` / `shareText(text)` | 原生提示与分享 |

---

## 常见问题与限制

| 问题 | 说明与处理 |
| --- | --- |
| 导入后提示「找不到原 PDF 文件」 | 应用只存引用；原 PDF 被移动、重命名或删除。请重新导入，原笔记数据在 `data/<id>.json` 中仍在。 |
| 谷歌翻译失败 | 谷歌文本翻译需访问 `translate.googleapis.com`；Android 开 VPN，桌面端检查系统代理，或在右上角「⋯ → 翻译服务设置」改用微软 / 百度 / 有道 / DeepL / DeepLX / AI。 |
| 圈选不显示文字、也不提示提取 | 这是 v3.6 的预期行为：圈选摘录只生成选区截图；需要文字请开启「自动 OCR」，或使用「截图翻译」模式。 |
| 扫描件 PDF 转 Markdown 提示无文字层 | 内置 `pdf2md.js` 仅处理数字版 PDF；扫描件请安装/使用 Windows 完整版内置 MinerU，或先用截图翻译 OCR。 |
| Windows 未签名提示 | 未做代码签名；点「更多信息 → 仍要运行」。 |
| macOS 提示「已损坏」或无法打开 | 未做 Apple 公证；右键打开，或执行 `xattr -dr com.apple.quarantine /Applications/MarginNote.app`。 |
| MinerU 解析很慢 | `advanced` 档走 1.2B VLM，CPU 上很慢；日常推荐 `auto` / `flash` / `basic`，复杂版面用 `standard`。 |
| 完整版 ZIP 超过 2 GiB | GitHub Release 单附件上限 2 GiB；当前约 1.80 GB，后续若模型增大需拆分附件或改用外部托管。 |
| 公众号文章链接导入显示异常 | 当前仓库源码不包含公众号链接导入功能；该问题属于另一个应用，无法在本项目修复。 |

### 已知验证边界

- Windows / macOS 运行器由 Linux 交叉构建，已在 Linux 同构 Go 服务、Wine（版本探测与依赖导入）及 Playwright 中验证主要链路；真实 Windows 上内置 MinerU 的完整解析、Win32 原生文件选择框与 `%LOCALAPPDATA%` 路径仍建议首次解压后实测一次。
- macOS `.app` 已验证 Fat Mach-O、Info.plist 与图标，但未在真实 macOS 机器上弹出验证 `osascript` 与 `--app` 窗口行为。
- Android 演示签名仅用于开发/体验，正式分发请替换 keystore。
