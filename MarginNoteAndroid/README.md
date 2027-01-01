# MarginNote Lite · Android 版

把原来的单页 Web 应用（`MarginNote v3.html`）改造为可独立安装的离线 Android App：保留原版「PDF 阅读 + 圈选摘录 + 涂鸦/橡皮擦 + OCR + 图文混排脑图 + 导出」全部能力，并补齐了移动端外壳与原生集成。

> 同一套前端资源也用于 **Windows / macOS 桌面版**（`MarginNoteWindows/`，Go 单文件启动器 + 系统浏览器的 `--app` 窗口，见其 README）。桌面版只是在 `library.js` 里新增了 `window.MNDesktop` 存储分支，Android 与浏览器端行为不变。

| 项目 | 说明 |
| --- | --- |
| 包名 | `com.marginnote.lite` |
| 版本 | 3.6（versionCode 9） |
| minSdk / targetSdk | 24 / 34 |
| 安装包 | `MarginNote-v3.6.apk`（约 26 MB，已签名，可直接安装） |
| 依赖 | 无第三方库；纯 `WebView` + 本地 HTTP 服务 + 原生 JS Bridge |

## 一、相比原 Web 版的改造点

### 1. WebView 容器与离线资源
- 全部前端资源（`pdf.js`、`jspdf`、`pdf-lib`、`PaddleOCR PP-OCRv4` 模型、`onnxruntime-web`、CMap）打进 APK 的 `assets/`，完全离线可用。
- 页面不通过 `file://` 加载，而是由 App 内一个只监听 `127.0.0.1` 的迷你 HTTP 服务（`AssetWebServer`）提供：
  - 避免 `file://` 下 Web Worker、`fetch`、IndexedDB 受限；
  - 书架里的 PDF 以支持 **HTTP Range（206）** 的 `/__book/<id>.pdf` 暴露给 pdf.js，实现真正的 **1GB / 千页级流式按需加载**，整份文件不会读进内存；每本书的笔记数据通过 `/__bookdata/<id>`（GET / POST）读写。
- OCR 改为本地 **PaddleOCR PP-OCRv4**（ONNX Runtime Web / WASM，无 WebGL 依赖），模型、字典、wasm 全部随包分发，断网可用；推理放在 Web Worker 中，不阻塞界面。
- **圈选与翻译分离**：圈选摘录只截取选区图像，不提取 PDF 选区文字层，也不显示「正在提取选区文字」；开启「自动 OCR」时才对截图执行本地 PaddleOCR。截图翻译则优先按选区几何从 PDF 文字层直接取原始字符（逐 item 包围盒求交、按行拼接、中文不插空格），数字 PDF 免 OCR；只有文字层为空的扫描件/图片才回退 PaddleOCR。
- **数字版 PDF 转 Markdown**：桌面端右上角「⋯ → PDF 转 Markdown」，手机端右上角「⋯（更多）→ PDF 转 Markdown」。纯本地解析当前 PDF 的文字层（不联网、不上传），参考 docling 的数字 PDF 解析流水线：剔除页眉页脚 / 页码（跨页重复检测 + 页边小字号行）、统计正文字号、标题分级（H1~H4，连续同级别标题行合并）、双栏版式识别并按栏重排阅读顺序、段落合并（同段折行拼回整句：中文不插空格、英文补空格、行尾断词去连字符；跨行句子拼接会按文档实际行距自适应判断段落边界（行距 1.5~2 倍也不会被拆成一行一段）；跨页、跨栏时长句 / 长段 / 标题 / 列表项会自动续接（页边界落在句中时直接合并，不再被分页注释或分栏切断）；双栏页右栏短行也能正确归栏；中文与英文 / 数字混排保留空格；页眉页脚剔除更准确。）、无序/有序列表（含缩进层级与续行合并）、多列左边界对齐的表格转 Markdown 管道表格、等宽字体代码块（按 x 偏移恢复缩进），并把一些 PDF 文字层里常见的「康熙部首 / CJK 兼容汉字」（如 ⾔ ⽂ ⾥）还原为正常汉字。转换完成后弹窗展示统计与预览，并自动保存同名 `.md` 文件（也可点「保存 .md 文件」/「复制 Markdown」）；多页文档每页前带 `<!-- 第 N 页 -->` 注释。扫描版 / 纯图片 PDF 没有文字层，会提示不适用（可改用截图翻译里的本地 OCR）。核心实现位于 `assets/js/pdf2md.js`。
- **截图翻译（提取文字 → 文本翻译）**：切换到「截图翻译 / 翻译」模式，在 PDF 上框选区域 → 截取选区图像并优先读取 PDF 文字层 → 文字层为空时由翻译弹窗内的本地离线 PaddleOCR 识别截图文字，并按句末标点合并断行 → 按右上角「⋯ → 翻译服务设置」中选定的服务把文字发给对应翻译接口（默认谷歌 `translate.googleapis.com`，也可切微软 / 百度 / 有道 / DeepL / DeepLX / AI）→ 目标语言固定为中文；翻译成功后弹窗只显示译文，左上角提供「显示原文」（显示时只展示原文，再次点击恢复译文）与「复制」（复制当前显示的原文或译文），右上角仅保留关闭按钮（失败时才展示原文、错误提示与重试/复制等按钮）。Android 通过原生 Bridge（`translateText`）发起请求，桌面端通过本地服务 `/__api/translate` 转发，规避 WebView / 浏览器 CORS 限制。
  - **网络与代理**：弹窗内不再提供代理设置项。谷歌文本翻译在桌面端会自动识别系统代理（Windows 用 WinHTTP，含 PAC 自动代理脚本与注册表；macOS 用 `scutil --proxy`）、环境变量及本机常见代理端口（7890、1080、10809 等）；Android 端走系统网络（开启 VPN 即可）。国内网络无法直连 `translate.googleapis.com` 时，可开启 VPN 或改用百度 / 有道引擎。
  - **手动兜底**：谷歌文本翻译不可用时，弹窗会提示检查网络或切换引擎；「保存截图」可把框选截图存到下载目录，贴到浏览器版谷歌翻译或其它工具。
  - **国内翻译（百度 / 有道，不需要代理或 VPN）**：点右上角「⋯（三个点）→ 翻译服务设置」把引擎切换为「百度翻译」或「有道翻译」后，流程为 **圈选截图 → 弹窗内本地离线 PaddleOCR 识别截图文字 → 直连国内文本翻译接口** 返回译文，不再访问 Google。密钥保存在 App 私有 SharedPreferences 中，可随时点「测试翻译」验证是否可用。
    - 百度翻译：到 `fanyi-api.baidu.com` 注册并开通「通用文本翻译」，在「管理控制台 → 我的服务」复制 APP ID 与密钥（个人认证每月 5 万字符免费；请求按官方规则做 MD5 签名，超长文本自动分段）。
    - 有道智云：到 `ai.youdao.com` 创建「文本翻译」应用，复制应用 ID 与应用密钥（请求按官方 v3 规则做 SHA-256 签名，超长文本自动分段）。
    - 接口调用由 Android 原生层（`translateText` / `getTranslateEngineConfig` / `setTranslateEngineConfig` / `testTranslateEngine`）完成，直连国内接口，不走系统代理；桌面端对应 `/__api/translate/engine`、`/__api/translate/engine/test`，配置保存在数据目录的 `translate_engine.json`。
  - **更多翻译服务（参考 read-frog 的翻译提供方补充）**：同样在右上角「⋯ → 翻译服务设置」中切换。
    - 微软翻译（Microsoft Translator）：`edge.microsoft.com/translate/translatetext` 免费接口，无需 API Key，支持中英日韩法德西俄等语言。
    - DeepL：调用 `api-free.deepl.com/v2/translate`（Key 以 `:fx` 结尾）或 `api.deepl.com/v2/translate`，填 API Key 即可。
    - DeepLX：填公共或自建接口地址（如 `https://api.deeplx.org/{{apiKey}}/translate`、`http://127.0.0.1:1188/translate`），支持 `{{apiKey}}` 占位符。
    - AI 大模型翻译：统一调用 OpenAI 兼容的 `/chat/completions`，覆盖 OpenAI、DeepSeek、Google Gemini、Anthropic Claude、xAI Grok、OpenRouter、硅基流动、Groq、Mistral AI、DeepInfra、Together AI、Perplexity、MiniMax、Moonshot（Kimi）、阿里百炼（通义千问）、火山方舟（豆包）、Ollama 本地模型等；界面内置服务商预设，自动填充 Base URL 与示例模型（模型名可改）。
    - 配置字段保存在 `translate_engine.json` / Android SharedPreferences 中：`engine`、`deeplApiKey`、`deeplxUrl`、`deeplxApiKey`、`aiBaseUrl`、`aiApiKey`、`aiModel` 等；所有新引擎均支持「测试翻译」校验。

### 2. 移动端界面（宽度 ≤ 900px 生效）
桌面版三栏布局在手机上不可用，因此加了一层独立外壳（`css/mobile.css` + `js/mobile.js`），不改原版逻辑：

- **顶栏**：文档标题 + 页数/摘录数副标题、「书架」、更多。
- **底部标签栏**：阅读 / 摘录 / 脑图，替代原版左右分栏。
- **书架**：独立全屏页（目录 chips + 横排书籍列表（仅显示文件名）+ 书籍/目录操作面板），支持新建/重命名/删除目录、把书移动到目录、按目录筛选、重命名/删除书籍。
- **模式条**（仅阅读页）：圈选 / 涂鸦 / 橡皮 / 浏览 / 翻译 分段切换、当前颜色、画笔设置。
- **底部抽屉**：打开书架 / 导入 PDF、示例 PDF、PDF 转 Markdown、导出摘录 HTML / 导出/导入 JSON、画笔粗细、自动 OCR 开关、节点操作（长按脑图节点呼出）。
- 桌面端（平板横屏 / 大屏）仍自动回退到原版三栏布局。

### 3. 触屏手势（针对原版鼠标事件做的专项适配）
原版全部使用 `mousedown/mousemove/mouseup`，直接搬到手机上无法绘制。新增手势层：

| 场景 | 手势 |
| --- | --- |
| 圈选摘录 | 长按页面约 0.3 秒后拖动框选；未长按直接滑动 = 正常滚动页面 |
| 涂鸦 / 橡皮 | 单指直接拖动绘制、擦除（`touch-action: none` 防止误滚动） |
| 阅读页 | 单指滚动（放大后可上下左右拖动）；双指捏合缩放 PDF（结束手势后按新缩放级别重排） |
| 脑图 | 单指拖动空白处平移；拖动节点改父级（原逻辑保留）；双指捏合缩放；长按节点弹出节点操作面板 |
| 图片 | 轻点摘录快照 / 脑图插图放大预览；点「第 N 页 · 定位」自动切回阅读页并滚动高亮 |

### 4. 原生能力接入（`AndroidApp` JS Bridge）
| 能力 | 实现 |
| --- | --- |
| 导入 PDF 到书架 | `ACTION_OPEN_DOCUMENT`（SAF）可多选，申请持久化读权限后只登记 `content://` 引用（不复制原件），回调前端入库/打开；原 PDF 保持原位 |
| 书架元数据 | `libraryGet()` / `librarySave(json)` 读写 `files/library/library.json`（目录、书籍、上次阅读的书） |
| 每本书的笔记数据 | 本地 HTTP `/__bookdata/<id>` GET/POST（原子写入 `files/library/data/<id>.json`），页面隐藏时用 `saveBookDataSync()` 同步兜底 |
| 从其它应用打开 PDF | `ACTION_VIEW`（`application/pdf`）→ 自动导入书架并打开；同名同大小已存在则复用原书数据 |
| 选择图片（脑图 / 卡片插图） | `pickImages(requestId)`：系统图片选择器可多选，原生 `BitmapFactory` 解码（支持 HEIF）、按 EXIF 纠正方向、限最长边 1280 并压成 JPEG 后回传 data URL，绕开各家 ROM 对 WebView 文件选择器的差异 |
| 导出文件 | 重写 `HTMLAnchorElement.click` 拦截 `blob:` 下载，base64 交回原生写入系统 **下载/MarginNote/**（Android 10+ 走 MediaStore，无需存储权限） |
| 返回键 | 先关闭弹窗 / 书架操作面板 / 书架 / 抽屉 / 颜色浮层 / 灯箱 / 从其它标签回到阅读页，再按一次才退出 |
| 图片 / JSON 文件输入 | 保留 `onShowFileChooser`（自行解析 `data + clipData`，多选可靠） |

### 5. 书架与「按书同步」的数据

- **书库存储**（应用私有目录，无需任何存储权限）：

  | 路径 | 内容 |
  | --- | --- |
  | `files/library/library.json` | `{ folders:[{id,name}], books:[{id,title,size,folderId,lastOpenedAt,lastPageNum,pageCount,noteCount,source}], lastBookId }`；`source` 是原 PDF 的 `content://` 引用 |
  | `files/library/books/<id>.pdf` | 仅旧版本复制进来的副本（兼容回退读取；新导入不再写入） |
  | `files/library/data/<id>.json` | `{ version:2, updatedAt, notes:[…], doodles:{…} }`，一本书一份 |

- **打开即同步**： `openBook(id)` 先 flush 当前书的改动 → 销毁旧文档并清空 `state.notes / doodles` → 用 `/__book/<id>.pdf` 流式加载 PDF → 读取 `/__bookdata/<id>` 还原摘录、脑图、涂鸦 → 恢复上次阅读页（`lastPageNum`）→ 更新「最近打开」排序。
- **自动保存**：1 s 轮询状态签名（节点标题/内容长度/父子关系/折叠/颜色/涂鸦笔迹）+ 包装 `syncNoteRichContent` / `updateSelectedNodeField` 立即打脏标记，900 ms 防抖后整份 JSON POST 保存；切换书籍、打开示例、删除当前书前先 `flush`；`visibilitychange` / `pagehide` 时同步落盘兜底。
- **浏览器环境**：同一套 `library.js` 在非原生环境自动切换到 IndexedDB（`kv` 存书架、`pdfs` 存 Blob、`data` 存笔记），所以桌面浏览器打开也能用书架并保持同样的数据同步行为。
- **导入去重**：从系统「打开方式」进来的 PDF 若书架上已有同名同大小书籍，直接复用原书与原笔记，不再重复登记。
- **上次阅读恢复**：`library.json` 记录 `lastBookId`，启动后自动打开该书并恢复数据；没有记录时显示带「打开书架 / 试试示例」的空态引导。

### 6. 界面预览

| 阅读页（圈选矩形 + 涂鸦） | 摘录卡片（涂鸦已合成进截图） | 脑图 | 画笔与识别 | 书架（目录 + 书籍） |
| --- | --- | --- | --- | --- |
| ![read](docs/screenshots/02-read.png) | ![cards](docs/screenshots/03-cards.png) | ![mindmap](docs/screenshots/04-mindmap.png) | ![tools](docs/screenshots/05-tools.png) | ![bookshelf](docs/screenshots/06-bookshelf.png) |

## 二、目录结构

```
MarginNoteAndroid/
├─ settings.gradle.kts / build.gradle.kts / gradle.properties
├─ gradlew / gradlew.bat / gradle/wrapper      # 可直接 ./gradlew assembleRelease
├─ docs/screenshots/                           # 界面预览图
└─ app/
   ├─ build.gradle.kts
   ├─ keystore/marginnote-debug.jks            # 演示签名（release 复用）
   └─ src/main/
      ├─ AndroidManifest.xml
      ├─ java/com/marginnote/lite/
      │   ├─ MainActivity.java                 # WebView 容器、SAF 导入、图片选择与压缩、JS Bridge、返回键
      │   ├─ LibraryStore.java                 # 书库文件布局：library.json / data/*.json（PDF 只存 source 引用，books/ 仅兼容旧副本）
      │   └─ AssetWebServer.java               # 127.0.0.1 静态资源 + Book Range 服务 + 笔记数据读写
      ├─ res/                                  # 主题、图标、字符串
      └─ assets/
          ├─ index.html                        # 由原 MarginNote v3.html 改造
          ├─ css/mobile.css                    # 移动端外壳样式
          ├─ css/library.css                   # 书架 / 目录 / 操作面板样式
          ├─ js/mobile.js                      # 外壳 DOM、触屏手势、下载拦截、原生图片选择回调
          ├─ js/library.js                     # 书架逻辑：目录、导入、打开、自动保存与恢复（原生 + IndexedDB）
          ├─ libs/
          │   ├─ pdf.min.js / pdf.worker.min.js / jspdf.umd.min.js / pdf-lib.min.js
          │   └─ paddleocr/                    # ort.min.js + ort-wasm-simd.wasm + models(det/rec/dict)
          ├─ cmaps/                            # pdf.js CMap（中文 PDF 字体映射）
          ├─ js/ocr-core.js                    # PaddleOCR 推理管线（检测后处理 + CTC 解码，纯 JS）
          └─ js/ocr-worker.js                  # Web Worker：加载 wasm / 模型并接收识别请求
```

原 HTML 的改动点：viewport（禁止缩放）、引入 `mobile.css` / `library.css` / `library.js` / `mobile.js`、把 OCR 调用从 `tesseract.js` 换成新的 `getOcrWorker()`（返回同一个 `recognize()` 形状，业务代码零改动）、插图上传优先走原生图片选择器、脑图布局改为「DOM 实测高度」两遍排版（修复多图节点重叠）、若干提示文案。

## 三、构建

```bash
# 需要 JDK 17+ 与 Android SDK（platform 34 / build-tools 34.0.0）
export ANDROID_HOME=/path/to/android-sdk
export JAVA_HOME=/path/to/jdk

./gradlew assembleRelease     # 产出 app/build/outputs/apk/release/app-release.apk
./gradlew assembleDebug       # 调试包
```

也可以直接用 Android Studio 打开 `MarginNoteAndroid` 目录运行。

> 说明：`app/keystore/marginnote-debug.jks` 仅为演示用自签证书（口令 `marginnote`），正式发布请替换为自己的 keystore。

## 四、关键实现细节

### 1GB PDF 的 Range 流式加载
- `AssetWebServer` 用 `ServerSocket` 监听随机端口，每个连接一个线程（pdf.js 会并发多个分片请求）。
- `/__book/<id>.pdf` 按 `library.json` 里该书的 `source`（`content://` URI）通过 `ContentResolver.openInputStream` 打开原文件，跳过前 `start` 字节后流式读取指定区间（不复制、不改写原 PDF）；旧版 `books/<id>.pdf` 副本仍用 `RandomAccessFile.seek()` 读取。书籍 id 严格校验 `[A-Za-z0-9_-]{1,64}`，杜绝目录穿越。
- 完整支持 `Range: bytes=start-end`、`bytes=start-`、`bytes=-suffix`，越界返回 416，`HEAD` 返回头部，响应带 `Accept-Ranges: bytes` 与 `Content-Range`。
- 静态资源仍走 `assets/`，路径做了 `..` 穿越拦截。

### 放大后的滑动卡顿优化（本次修复）

现象：手机上放大 PDF 后再滑动明显掉帧。排查到的原因与修复：

1. **涂鸦层白占整页内存**：每页都创建了整页大小的 `pdf-doodle-layer` canvas（即使没有涂鸦）。放大到 220% 时单页达 1963×2778（约 545 万像素 / 22 MB），几十页就是上百 MB GPU 纹理，滑动合成大受影响。现改为没有笔迹时 canvas 为 0×0 且 `display:none`，有笔迹时才按整页尺寸创建；重绘时尺寸不变就不再重设 `width/height`（画一笔不再每帧重新分配整页后备存储），橡皮擦清空后立即释放。
2. **滚动时用高清分辨率现场渲染**：放大后每页 PDF canvas 达 1964×2778，滑进新页时同步渲染一次要几百毫秒，滑一下卡一下。现引入 `state.scrolling`：滑动中新进视口的页只渲染低清预览（dpr ≤ 0.5 且 ≤ 80 万像素，约 655×926），停止滚动 140ms 后把可见页升级成高清（dpr ≤ 1.5、单页上限约 650 万像素）；升级时先渲染到离屏 canvas，完成后再替换旧 canvas，不闪白；滑动中已有高清页不会被降级。
3. **每帧遍历全部页**：原 `updateVisiblePagesLazy()` 每帧对全部页做保留/回收判断（千页 PDF 每帧上千次访问）。现只遍历新旧视口范围（通常 2~4 页），页码输入框仅在页码变化时写入。
4. **放大后左右拖不动 / 左侧看不到**：页面宽于屏幕时 flex `align-items:center` 把溢出推到左侧且无法滚回（`scrollLeft=0` 时页面左边在屏幕外 -460px），`touch-action: pan-y` 又禁止横向平移。现 `.pdf-page-wrapper` 用 `margin-left/right:auto`（放得下居中，溢出时左对齐可完整横向滚动），移动端遮罩改为 `touch-action: pan-x pan-y`。
5. 顺带修复：`jumpToPageNumber` 的偏移 `-12px` 大于页间距 10px，跳页后上一页底部仍有 2px 可见，页码会显示成前一页；改为 `-4px`。

实测（390×844 触屏 + 24 页测试 PDF，缩放 220%，Chromium）：

| 指标 | 优化前 | 优化后 |
| --- | --- | --- |
| 页面 canvas + 涂鸦层总像素（当前 DOM） | 2822 万（约 113 MB） | 1186 万（约 47 MB） |
| 滑动中进入新页的渲染耗时（24 页测试） | 35 ms（高清 1964×2778） | 19 ms（低清 785×1111） |
| 连续滑动 240 帧的 long task | 145 ms、61 ms | 无 |
| 最大帧间隔 | 150 ms | 16.8 ms |
| 放大后横向可滚动 | 600px 左侧内容永远看不到 | `scrollLeft` 可达最大值（932），左边缘正常显示 |
| 停止滑动后可见页 | — | 升级为 1964×2778 高清 |

### 脑图节点插图（本次修复）
1. **Android 端选择图片**：重做为原生 `pickImages`（`ACTION_GET_CONTENT` + 多选）：原生解码（HEIF / 大图 / 透明 PNG 铺白底）、按 EXIF 旋转、限最长边 1280 压成 JPEG（质量 82）后以 data URL 回传。此前依赖 WebView `<input type=file>`，部分 ROM 只回单个 Uri、`File.type` 为空或返回 `application/octet-stream`，前端按 `type.startsWith('image/')` 过滤会把用户选的图片全部静默丢弃；且 `parseResult` 对多选不可靠。浏览器端仍保留文件输入，过滤条件放宽为「MIME 或扩展名」，失败的文件会逐个提示而不是整体失败。
2. **节点重叠**：原布局只按 `图片 130px / 文本行数` 估算高度，插入多张图（或多段文本）后估算值明显偏小，节点互相压住、连线错位。现改为两遍排版：先按估算摆好并渲染，再读取每个节点真实 `offsetHeight` 重算位置与连线；图片异步加载完成 / 失败后（`load` / `error`）再触发一次重排。
3. **可见性**：手机端在脑图里插图后自动把该节点居中到视野内；仍支持点按 / 双击图片打开灯箱放大。

### PaddleOCR（PP-OCRv4）本地离线识别
- **模型**：`ch_PP-OCRv4_det_infer.onnx`（4.7 MB）、`ch_PP-OCRv4_rec_infer.onnx`（10.8 MB）、`ppocr_keys_v1.txt`（6623 字字典），来自 `@gutenye/ocr-models`；推理用 `onnxruntime-web 1.17.3` 的 `ort-wasm-simd.wasm`（10.5 MB，单线程 WASM，不依赖 WebGL / 跨源隔离）。
- **不用 OpenCV**：常见的 JS 版 PaddleOCR 会额外带 10 MB 的 `opencv.js` 来做 `findContours` / `minAreaRect` / warp。这里在 `js/ocr-core.js` 中自己实现：
  1. DB 概率图按 0.3 二值化，8 邻域连通域标记（迭代式 DFS，避免递归爆栈）；
  2. 每个连通域用二阶矩求主轴方向，得到**旋转矩形**（等价 `minAreaRect`），再按 `6× unclip_ratio / perimeter` 外扩；
  3. 识别阶段按该角度做一次双线性仿射采样，同时完成裁剪、纠偏与缩放到 48 高（等价 `warpPerspective`）；
  4. CTC 贪心解码（去 blank、去相邻重复），字典下标 0 为 blank、末位为空格。
- **准确率对齐**：识别结果与 Python `rapidocr_onnxruntime`（同为 PP-OCRv4）在合成扫描页上逐字一致；倾斜 1.5°/2.5°/6°、反色（深色底）、纯英文数字、小尺寸单行等场景均验证通过。
- **大图分块检测**：整图检测最长边上限 1024 px，超过时切成 ≤1024 px 的块（12% 重叠，最多 4 块）逐块检测，每块只保留“核心区”内的框避免重复；避免大截图被整体缩小后小字检测框不准。
- **性能**：桌面 x86 无头浏览器上，一段 5 行文字约 0.8 s、整页（1240×1754，9 行）约 1.8 s；首次含模型加载约 1.5 s。识别在 Worker 中执行，界面保持可交互。
- **Worker 协议**：主线程把选区画到 canvas → `getImageData` → 把 `ArrayBuffer` 零拷贝转交给 Worker；Worker 回传 `{text, lines}`。失败可通过 `onerror` 重置 Worker 以便重试。

### 前端资源与版本
- `pdf.js 3.11.174`（legacy UMD，全局 `pdfjsLib`，与原代码写法一致）
- `jspdf 2.5.1`、`pdf-lib 1.17.1`
- `PaddleOCR PP-OCRv4`（det + rec + 字典）+ `onnxruntime-web 1.17.3`（wasm，simd，单线程）

## 五、验证记录

1. **Java 服务端 JVM 桩测试（31 项全过）**：静态资源与新增 `library.js/library.css`、404、路径穿越、`importUri` 生成书籍元数据、`/__book/<id>.pdf` 全量 / 三种 Range / 416 / HEAD / 不存在 / 非法 id、`/__bookdata/<id>` 默认 `{}` / POST 覆盖 / GET 逐字节回读（含中文与 base64 图片）/ 非法 id 400 / 多书数据隔离、`writeData` 同步写入、`library.json` 读写、删除书籍文件后 404 与数据清空、12 路并发 Range 合并逐字节一致、worker / cmap 可读。
2. **移动端无头浏览器仿真（390×844 触屏，Playwright + CDP 真实 touch 事件）**：
   - 加载 3 页测试 PDF，缩放 61%，懒加载渲染正常；
   - 涂鸦模式单指拖动画出 1 条笔迹，并同步到摘录卡片；
   - 圈选模式长按 0.4s 拖动生成 1 条带截图与选区坐标的摘录；
   - 浏览模式单指滑动翻页（scrollTop 生效）；
   - 摘录 / 脑图标签切换、卡片渲染、自建节点、检查器显示正常；
   - 导出 JSON / 摘录 HTML 被拦截并调用 `saveFile`（base64 数据完整）；
   - 返回键依次关闭抽屉 → 回到阅读页 → 返回 false（交还系统退出）；
   - 点击「第 2 页 · 定位」自动切回阅读页并滚动高亮；
   - 双指捏合 61% → 120%；
   - 长按脑图节点弹出操作面板并成功添加子节点；
   - 离线 OCR：Worker 加载本地 wasm + PP-OCRv4 模型识别成功，文字直接写入节点内容并移除截图。
3. **构建产物**：`assembleDebug` / `assembleRelease` 均通过，`apksigner verify` 校验通过。

4. **OCR 专项测试**（Playwright，经 `getOcrWorker()` 走完整应用链路）：
   - 合成印刷体（中文标题 + 正文 + 英文 + 标点）、模拟扫描页（含噪点与 0.7px 模糊）、局部裁切、纯英文数字、反色、倾斜 1.5°/2.5°/6° 全部识别正确；
   - 与 `rapidocr_onnxruntime` 对照组逐字比对，见上节「准确率对齐」；
   - 识别耗时 0.2 s（单行）~ 1.8 s（整页）；书目切换后 OCR 流程回归通过。

5. **书架端到端测试（Playwright）**：
   - 桌面浏览器模式（IndexedDB）：空态 → 新建目录「考研」 → 导入 PDF 自动打开 → 新建摘录 + 自建节点 → 2 s 内自动保存（书架 `noteCount` 同步更新）→ 导入第二本（同一 PDF）后 `notes=0` 数据互不串 → 第一本加 2 条数据、切回上一本数据完整恢复 → 重命名 / 移动到未分类 / 目录筛选 → 刷新页面自动恢复上次打开的书与 2 条数据 → 删除书籍；
   - 原生桥模拟（移动端 390×844 触屏，`AndroidApp` mock + 路由模拟 `/__book`、`/__bookdata`）：空态「打开书架」入口 → 新建目录 → 导入回调自动打开 → 自动保存 POST 命中 → 脑图节点经 `pickImages` 一次插入 2 张图 → 再加 2 个根节点实测无重叠 → 第二本独立数据 → 切回第一本恢复 4 条节点且图片保留 → 返回键先关书架 → 卡片模式 `＋ 插图` 同样走原生选择器；
   - 阅读位置恢复：跳到第 3 页后切书再切回，自动回到第 3 页（原 scrollTop 记录在 `library.json`）；
   - 解包 APK 内 `assets` 用独立服务复跑完整流程（空态按钮、导入、摘录、浏览器插图、刷新恢复）无报错、无 404。

6. **引用存储改造（只存 source，不复制 PDF）**：
   - Android：`importUri` 只返回 `{id,title,size,source}` 并申请持久化读权限；`AssetWebServer` 按 `library.json` 的 `source` 用 `ContentResolver` 读取原文件并提供 Range；`books/` 仅兼容旧副本。已通过 `assembleRelease` 编译；JVM/真机侧的 `ContentResolver` 读取路径未实测（见下方说明）。
   - Windows：`POST /__api/pick` 弹 Win32 多选文件框并登记引用；`/__book/<id>.pdf` 按 `source` 直接打开原文件；删除只清笔记数据与旧版副本。Linux 构建实测：登记中文路径、非 PDF/不存在拒绝、`books/` 不产生文件、HEAD/GET/Range 206/416、刷新恢复、缺失原文件提示、删除保留原 PDF、旧版 `books/` 副本回退，浏览器端零报错。
7. **引用存储回归**：桌面端 Playwright 1360×860 流程通过（模拟 `/__api/pick` 返回引用元数据 → 自动打开 3 页 PDF → 摘录自动保存到 `data/<id>.json` → 刷新自动恢复 → 原文件缺失时提示「找不到原 PDF 文件（可能已被移动或删除）」→ 删除书后 `data` 清理且原 PDF 保留 → 旧版副本可打开）。

8. **放大滑动性能回归（本次）**：24 页测试 PDF、390×844 触屏、缩放 220%：滑动中进入的新页为低清预览（宽 785），停止 140ms 后可见页为高清（宽 1964），非可见的缓冲页保持低清；无涂鸦页的涂鸦层为 0×0（0 个非零涂鸦 canvas），画一笔后分配整页 canvas、擦除后恢复 0×0；跳页、圈选摘录（截图与标题正常）、切换摘录/阅读标签、回到适应宽度均通过，控制台零报错；桌面 1360×860 下居中与横向滚动同样正常。

> 未在真机 / 模拟器上跑安装（当前环境无 KVM，模拟器不可用）。Web 层与 Java 服务层已分别独立验证，集成点为标准 `WebView` API；原生图片选择 / SAF 多选 / `ACTION_VIEW` 导入的 Java 侧逻辑通过编译与 JVM 桩测试验证，未在真机实测。本轮「只存 URI 引用」改动中，Android 的持久化授权与 `ContentResolver` 按 Range 读取原文件仅通过编译，未在真机验证。Web 层与 Java 服务层已分别独立验证，集成点为标准 `WebView` API；原生图片选择 / SAF 多选 / `ACTION_VIEW` 导入的 Java 侧逻辑通过编译与 JVM 桩测试验证，未在真机实测。
> OCR 依赖 WebView 的 WASM SIMD：Android 8.0+ 的 Chromium WebView 默认支持；极老旧设备可能因缺少 SIMD 而回退到慢速版本。
