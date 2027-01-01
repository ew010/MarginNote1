# MarginNote Desktop（Windows / macOS 版）

把 Android 版同一套离线 web 应用（`index.html` + pdf.js + PaddleOCR + 书架）打包成桌面程序：Go 启动器内嵌全部前端资源，在本机 `127.0.0.1` 起一个小型 HTTP 服务，再用浏览器的 **`--app` 模式** 打开一个独立窗口（没有地址栏和标签页，看起来就是一个普通桌面应用）。关闭窗口后进程自动退出。

同一个 Go 工程同时产出 Windows 与 macOS 两个发行包，前端资源、服务逻辑、数据格式完全一致：

| 项目 | Windows | macOS |
| --- | --- | --- |
| 发行包 | `MarginNote-v3.6-windows-x64.zip`（内置 MinerU 运行时，约 2.2 GB；轻量版 `MarginNote-v3.6-windows-x64-lite.zip` 约 35 MB） | `MarginNote-v3.6-macos-universal.zip`（`MarginNote.app`，通用二进制，含 Apple 芯片 + Intel） |
| 运行要求 | Windows 10 / 11 x64；系统自带 Edge（或 Chrome） | macOS 11+；Chrome / Edge / Chromium / Brave 之一（没有时回退系统默认浏览器） |
| 数据目录 | `%LOCALAPPDATA%\MarginNote\` | `~/Library/Application Support/MarginNote/` |

| 项目 | 说明 |
| --- | --- |
| 版本 | 3.6（与 Android v3.6 共用同一份前端资源） |
| 联网 | 完全离线，仅监听 `127.0.0.1`；书库和笔记均为本地文件 |

## 使用（Windows）

1. 解压后双击 `MarginNote.exe`。启动时若系统弹出「Windows 已保护你的电脑」（未签名程序），点「更多信息 → 仍要运行」即可。
2. 首次打开会直接进入**书架**：点「导入 PDF」弹出系统文件选择框，可一次选择多个 PDF。**只登记原文件路径，不复制 PDF**；原文件被移动、重命名或删除后，对应书籍会打不开（笔记数据不受影响）。
3. 也可以直接把 PDF 文件拖到 `MarginNote.exe` 图标上（或把 exe 设为 PDF 的默认打开方式）：启动时会自动把该 PDF 登记进书架并打开（`MarginNote.exe D:\书\xxx.pdf` 同理）。浏览器拿不到拖入窗口的原始路径，因此窗口内不支持拖拽导入，请用「导入 PDF」按钮。双击书卡打开，每本书的摘录、脑图、涂鸦、上次阅读页都会自动保存并在下次打开时恢复。
4. 桌面三栏：左边阅读 PDF（圈选摘录 / 涂鸦 / 橡皮擦 / 浏览模式 / 自动 OCR / 调色板），右边摘录卡片与思维导图，顶部是「书架、示例 PDF、导出摘录 HTML、导出 JSON、导入 JSON」。
5. 导出（摘录 HTML、JSON、脑图 PDF）不会走浏览器下载，而是**直接写入数据目录的 `exports` 文件夹**，页面右下角会提示完整路径。
6. 再次双击 `MarginNote.exe` 不会重复启动：检测到已在运行的书架服务后，直接把窗口打开到同一个实例。

### MinerU 高精度 PDF 解析（Windows 安装包已内置）

除内置的纯 JS 引擎（数字版 PDF 文字层，零依赖、瞬时完成）外，Windows 完整版安装包还内置了 **MinerU 4.5.7 运行时**，可解析复杂 PDF（版面分析、阅读顺序、公式转 LaTeX、复杂表格、扫描件 OCR）：

- `mineru-runtime/` 目录随安装包分发：嵌入式 Python 3.12 + MinerU 4.5.7 及其依赖（`python/Lib/site-packages`）+ basic / standard 档模型（ONNX 小模型 + 1.2B GGUF VLM，约 1.6 GB，`home/models`）。**无需安装 Python、无需联网下载模型**，解压即用。
- 打开任意 PDF → 右上角「⋯ → PDF 转 Markdown」：默认已勾选「MinerU 高精度解析」，直接用内置运行时解析；解析失败或关闭开关时自动回退内置 `pdf2md.js`。
- 「⋯ → MinerU 高精度设置」可查看检测状态（正常应显示“已检测到 内置 MinerU 运行时：4.5.7”）、选择档位 `auto / flash / basic / standard / advanced` 与超时。`flash / basic` 通常几秒，`standard` 数秒到数十秒，`advanced` 走 1.2B VLM、在 CPU 上很慢。
- 运行时以独立进程执行，环境变量锁定离线：`MINERU_HOME=<安装目录>\mineru-runtime\home`、`MINERU_MODEL_SOURCE=local`、`MINERU_MODEL_SMALL_BACKEND=onnx`、`MINERU_MODEL_VLM_ENGINE=llama-cpp`、`HF_HUB_OFFLINE=1`；设置仍保存在数据目录的 `mineru.json`。
- 若在设置里填了外部 `mineru-kit.exe` 路径（或本机 PATH 中有），会优先使用外部版本；留空则使用内置运行时。
- macOS 版不含内置运行时（体积与通用二进制原因），需自行安装外部 MinerU 后在设置里填写路径：`uv venv .venv --python 3.12` → `source .venv/bin/activate` → `uv pip install -U "mineru>=4.0,<5"`（首次运行自动下载约 2–3 GB 模型）。

## 使用（macOS）

1. 解压后把 `MarginNote.app` 拖到「应用程序」。首次打开需在 Finder 里**右键 → 打开 → 再点「打开」**（应用未做 Apple 公证 / 签名）；若提示「已损坏」，执行 `xattr -dr com.apple.quarantine /Applications/MarginNote.app` 后再双击。
2. 其余流程与 Windows 一致：首次打开进书架 →「导入 PDF」弹出系统文件选择框（通过 `osascript` 的 `choose file`，可多选）→ 只登记原文件路径，不复制 PDF。若系统询问是否允许控制 osascript，请点「好」。
3. 窗口用已安装的 Chrome / Edge / Chromium / Brave 的 `--app` 模式打开，使用数据目录里的独立 `browser/` 配置目录，不影响日常浏览器配置；都没有时退回系统默认浏览器（Safari），此时关闭标签后最多空闲 30 分钟退出。关闭窗口后启动器退出，并结束它自己启动的独立浏览器实例（macOS 上 Chrome 关窗后默认常驻 Dock）。
4. 命令行登记并打开 PDF：`open -a MarginNote --args "/路径/xx.pdf"` 或 `/Applications/MarginNote.app/Contents/MacOS/MarginNote "/路径/xx.pdf"`。也支持 `--portable`、`--data`、`--port`、`--serve`（含义同 Windows；便携模式的 `portable.txt` 放在 `MarginNote.app` 旁边）。
5. 便携模式：在 `MarginNote.app` 同一层文件夹放一个空文件 `portable.txt`，数据写到该目录的 `data/`。

macOS 默认数据目录 `~/Library/Application Support/MarginNote/`，内部结构与 Windows 完全相同（`library.json`、`data/<id>.json`、`exports/`、`browser/`、`margin-note.log`，旧版 `books/<id>.pdf` 兼容读取）。

### 数据保存在哪里

默认 `%LOCALAPPDATA%\MarginNote\`：

| 路径 | 内容 |
| --- | --- |
| `library.json` | 书架元数据：目录、书籍列表、每本书的页数 / 摘录数 / 上次阅读页，以及原 PDF 路径 `source` |
| `data\<id>.json` | 每本书的摘录、脑图节点、涂鸦（一本书一份） |
| `books\<id>.pdf` | 仅旧版本复制进来的副本（兼容回退读取；新导入不再写入） |
| `exports\` | 导出的 HTML / JSON / PDF |
| `browser\` | Edge 独立配置目录（窗口缓存，可随时删除） |
| `mineru.json` | MinerU 高精度解析设置（开关、命令路径、档位、超时） |
| `margin-note.log` | 启动、导入、导出、退出等简单日志 |

**便携模式**：把 `MarginNote.exe` 放到 U 盘等目录，在 exe 同目录新建一个空文件 `portable.txt`（或启动时加 `--portable`），数据就会保存到 `exe 同目录\data\`。

### 命令行参数

| 参数 | 作用 |
| --- | --- |
| `--portable` | 数据存放在 exe 同目录的 `data\` |
| `--data <目录>` | 指定数据目录 |
| `--port <端口>` | 固定监听端口（默认从 17650 起自动找空闲端口） |
| `--serve` | 只启动本地服务并输出地址，不打开窗口（调试用） |

环境变量 `MN_BROWSER` 可指定浏览器 exe 路径（默认按 Edge → Chrome 顺序查找）。

## 实现说明

```
MarginNoteWindows/
├─ main.go                 入口：数据目录、端口 / 单实例、窗口关闭后的退出判定
├─ server.go               本地 HTTP 服务：静态资源、/__book Range、/__bookdata、/__api
├─ launcher_windows.go     Windows：查找 Edge/Chrome、--app 窗口、MessageBox 报错
├─ pick_windows.go         Windows：Win32 GetOpenFileNameW 多选 PDF 文件框
├─ launcher_darwin.go      macOS：查找 Chrome/Edge/Chromium/Brave、--app 窗口、退出时结束独立浏览器实例、osascript 报错框
├─ pick_darwin.go          macOS：osascript choose file 多选 PDF 文件框
├─ launcher_other.go       开发调试（Linux），以及 portableBaseDir / cleanupBrowser 的空实现
├─ pick_other.go           其余平台的占位实现
├─ macos/Info.plist        MarginNote.app 的 Info.plist（版本、图标、PDF 文档类型）
├─ AppIcon.icns            macOS 图标（由 make-icns.py 从 icon-256.png 生成）
├─ make-icns.py            生成 AppIcon.icns
├─ versioninfo.json / icon.ico / resource_windows_amd64.syso    exe 图标与版本信息
├─ webassets/              由 Android 工程 app/src/main/assets 同步（go:embed 内嵌）
├─ sync-assets.sh          同步前端资源
├─ build.sh                交叉编译 dist/MarginNote.exe
└─ build-macos.sh          交叉编译 arm64 + amd64，makefat 合并为通用二进制，组装 dist/MarginNote.app
```

- **一套资源两处用**：`sync-assets.sh` 把 `../MarginNoteAndroid/app/src/main/assets` 原样复制到 `webassets/`，`go:embed all:webassets` 打进 exe。前端只多了一个 `window.MNDesktop` 标记：`library.js` 检测到它时，书架存储改走本地 HTTP API（`/__api/library`、`/__api/pick`、`/__api/import`、`/__api/book/<id>`、`/__api/export`），PDF 地址直接用 `/__book/<id>.pdf`；Android 与普通浏览器里该标记不存在，行为保持不变。
- **为什么用 Edge `--app` 模式**：Windows 10/11 默认都带 Edge，不需要额外运行时或 WebView2 SDK；`--app=http://127.0.0.1:<port>/index.html --user-data-dir=<数据目录>\browser` 打开的是无地址栏独立窗口，并且是独立进程 —— 关闭窗口即浏览器进程退出，启动器随即结束。每套数据目录是独立 profile，不干扰用户自己的浏览器。
- **只存引用**：`POST /__api/pick` 调用 Win32 `GetOpenFileNameW` 弹出系统多选文件框，只返回登记后的 `{id,title,size,source}`，不复制文件；`/__book/<id>.pdf` 按 `library.json` 里该书的 `source` 直接打开原文件（旧版 `books/<id>.pdf` 仍可回退读取）；删除书籍只删笔记数据与旧版内部副本，绝不动原 PDF。
- **Range 流式**：`/__book/<id>.pdf` 用 `http.ServeContent` 直接读原文件，完整支持 `Range` / `206` / `416` / `HEAD`，1GB 级 PDF 不会整份读入内存。
- **安全**：只监听 `127.0.0.1`；书籍 id 校验 `[A-Za-z0-9_-]{1,64}`，杜绝路径穿越；导出的文件名会去掉路径分隔符与 Windows 非法字符；登记路径时校验文件存在且文件头含 `%PDF-`。
- **退出时机**：页面每 10 秒心跳 `/__api/ping`，关闭窗口时 `pagehide` 用 `sendBeacon('/__api/bye')` 告别 —— 服务 2~3 秒内退出；若告别丢失，则在浏览器进程退出且 20 秒无请求后退出；回退到系统默认浏览器时 30 分钟无请求兜底。最小化时心跳仍会继续（浏览器会把定时器节流到 1 次/分钟，仍在 20 秒阈值之内），不会误退。

## 构建

需要 Go 1.21+（无需 Windows / macOS 机器，Linux 也能交叉编译）：

```bash
cd MarginNoteWindows
./sync-assets.sh    # 从 ../MarginNoteAndroid 同步前端资源
./build.sh          # Windows：交叉编译 -> dist/MarginNote.exe (GOOS=windows GOARCH=amd64)
./build-macos.sh    # macOS：arm64 + amd64 分别编译，makefat 合并为通用二进制 -> dist/MarginNote.app
```

`build-macos.sh` 需要 `makefat`（`go install github.com/randall77/makefat@latest`）把两个架构拼成 Fat Mach-O；Go 链接器已为 arm64 切片自动写入 ad-hoc 签名，满足 Apple Silicon 运行要求。app 包整体未做 Apple 公证，分发给用户时首次需右键打开。若在 macOS 本机构建，可再执行 `codesign --force --deep --sign - dist/MarginNote.app` 做整包 ad-hoc 签名。

本地调试可直接跑 Linux 构建：`go build -o /tmp/mn_desktop . && /tmp/mn_desktop --serve --port 18080 --data /tmp/mndata`。

### 重新生成内置 MinerU 运行时（`mineru-runtime/`）

1. 下载 [Windows 嵌入式 Python 3.12.10](https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip)，解压到 `mineru-runtime/python/`；把 `python312._pth` 改为：`python312.zip` / `.` / `Lib\site-packages` / `import site` 四行。
2. 在 Linux / macOS 上为 Windows 平台装依赖：`uv pip install --target mineru-runtime/python/Lib/site-packages --python-version 3.12 --python-platform windows "mineru>=4.0,<5"`（约 500 MB）。
3. 下载模型：`mineru-kit models download --tier standard`（默认放到 `~/.mineru/models/`，basic + standard 合计约 1.6 GB），复制到 `mineru-runtime/home/models/`；写入 `mineru-runtime/home/config.yaml`：
   `model: {source: local, small_backend: onnx, onnx_device: auto, vlm: {engine: llama-cpp}}`。
4. 放 `mineru-runtime/mineru_kit.py`：`from mineru.kit.main import main` / `sys.argv[0] = "mineru-kit"` / `sys.exit(main())`。
5. 把 `mineru-runtime/` 与 `MarginNote.exe` 放在同一目录即可，程序启动时自动探测并设置 `MINERU_HOME`、`MINERU_MODEL_SOURCE=local` 等离线环境变量；调试时也可用 `MN_MINERU_RUNTIME=<目录>` 指向任意运行时目录。

## 测试记录

- **接口测试（Linux 构建 + curl/python，只存引用版）**：登记本地路径（含中文文件名，返回 `source` 且 `books/` 不产生副本）、非 PDF / 不存在路径 400、`/__book` 全量 / `Range` 206 / 416 / `HEAD`、缺原文件 404、`/__api/library` 读写、`/__bookdata` GET/POST 中文 UTF-8 往返、导出重名自动编号与 `../` 名称清洗、删除书只清笔记数据且原 PDF 保留、旧版 `books/<id>.pdf` 副本回退、静态资源 MIME（`.js`、`.wasm` 为 `application/wasm`、`.onnx` 等）、路径穿越 404。
- **桌面端到端（Playwright 1360×860，连接 Go 服务；只存引用版）**：首次启动自动进入书架 → 模拟 `/__api/pick` 返回引用元数据（`{id,title,size,source}`）→ 登记后自动打开 3 页 PDF（`library.json` 写入 `source`，`books/` 无副本）→ 摘录自动保存到 `data/<id>.json` → 刷新自动恢复上次书籍 → 追加一本原文件缺失的书，点击提示「找不到原 PDF 文件（可能已被移动或删除）」且当前文档不受影响 → 删除书后笔记数据清理、原 PDF 仍保留 → 旧版 `books/<id>.pdf` 副本可正常打开；控制台零报错。
- **更早版本已测（本轮改动前）**：新建目录 → 导入自动打开 → 脑图插图落盘 → 导出 HTML 写入 `exports/` → 数据隔离 → OCR 约 1 秒识别。
- **OCR 回归**：桌面视口下圈选 → PaddleOCR 识别，1 秒出结果，文字正确、识别后节点截图清空。
- **MinerU 内置运行时（v3.4 引入）**：Windows 运行时在 Linux 上交叉构建（嵌入式 Python 3.12.10 + win_amd64 wheels + basic/standard 模型）；用 Wine 验证了 `python.exe mineru_kit.py --version` → `MinerU version: 4.5.7 / Python version: 3.12.10`（numpy 在 Wine 下因 `ucrtbase.crealf` 缺失无法加载，属 Wine 限制）。以 Linux 同构运行时（同一份 `config.yaml` + 同一份模型目录）跑通 Go 全部逻辑：`/__api/mineru` 返回 `builtin: true`、真实 MinerU 4.5.7 解析 PDF（standard 约 4 秒）、auto 档（不传 `--tier`）、basic / flash / advanced 档，以及前端 Playwright 全流程（检测状态“已检测到 内置 MinerU 4.5.7”、转换、自动导出、开关关闭后回退内置引擎、控制台零报错）。
- **单实例 / 退出**：第二实例探测到已有服务后打印地址并退出；页面关闭（`pagehide`）后服务约 2~4 秒退出。
- **macOS 构建校验**：`GOOS=darwin GOARCH=arm64` / `amd64` 交叉编译通过，`GOOS=darwin go vet` 无告警；`makefat` 合并后为 2 个切片的 Fat Mach-O（arm64 切片带 LC_CODE_SIGNATURE ad-hoc 签名，供 Apple Silicon 运行）；`Info.plist` 可被 plistlib 正常解析，`AppIcon.icns` 含 16–1024 共 11 个尺寸、可被 Pillow 读取。Windows / Linux 目标回归编译与接口冒烟（`/__api/ping`、`/__api/info`、静态页 200）通过。\n- **未覆盖（macOS）**：当前环境没有 macOS 机器，`.app` 未在真实 macOS 上运行过；`launcher_darwin.go` 的 Chrome `--app` 启动、退出时结束独立浏览器实例、`osascript` 报错框与 `pick_darwin.go` 的 `choose file` 文件选择框只做了交叉编译与脚本语法核对，未实际弹出验证；Gatekeeper / quarantine 首次打开提示依赖 macOS 标准行为（使用说明已写明右键打开与 `xattr` 命令）。\n- **未覆盖**：当前环境没有 Windows 机器 / 虚拟机，exe 未在真实 Windows 上运行过；exe 与测试用的 Linux 构建来自同一份代码与同一份 `webassets`，浏览器侧（Edge `--app` 窗口、Win32 `GetOpenFileNameW` 文件对话框、`%LOCALAPPDATA%` 路径、MessageBox）依赖标准 Windows 行为。其中本轮新增的 `pick_windows.go` 只做了交叉编译与结构体布局核对，未在真实 Windows 弹出验证；Linux 上则以路由模拟 `/__api/pick` 验证了后续完整链路。
