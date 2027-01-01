package main

import (
	"bytes"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf16"
)

// utf16NulTerminated 构造 Win32 OPENFILENAMEW 需要的过滤器：每段以 NUL 分隔，整体双 NUL 结尾。
// 注意：syscall.StringToUTF16 遇到 NUL 会直接 panic，因此必须手工拼装 UTF-16 码元。
func utf16NulTerminated(parts ...string) []uint16 {
	out := make([]uint16, 0, 64)
	for _, s := range parts {
		out = append(out, utf16.Encode([]rune(s))...)
		out = append(out, 0)
	}
	out = append(out, 0)
	return out
}

// 桌面版注入到 index.html 的标记：前端 library.js 据此启用本地服务后端
const desktopInjectedJS = `{"isDesktop":true,"version":"` + appVersion + `"}`

type app struct {
	dataDir    string
	booksDir   string
	notesDir   string
	exportsDir string
	logMu      sync.Mutex
	logFile    *os.File
	client     *http.Client
	lastReq    int64 // unix nano，最近一次请求时间
	byeAt      int64 // unix nano，页面关闭时 pagehide beacon 的时间（0 表示未告别）
	pickMu     sync.Mutex

	// MinerU 高精度解析（可选外部引擎）
	mineruMu   sync.Mutex
	mineruJobs map[string]*mineruJob
	detectMu   sync.Mutex
	detectKey  string
	detectAt   time.Time
	detectVal  mineruDetect
}

func newApp(dataDir string) (*app, error) {
	a := &app{
		dataDir:    dataDir,
		booksDir:   filepath.Join(dataDir, "books"),
		notesDir:   filepath.Join(dataDir, "data"),
		exportsDir: filepath.Join(dataDir, "exports"),
		client:     &http.Client{Timeout: 900 * time.Millisecond},
		mineruJobs: map[string]*mineruJob{},
	}
	for _, d := range []string{a.booksDir, a.notesDir, a.exportsDir, filepath.Join(dataDir, "browser")} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			return nil, err
		}
	}
	if f, err := os.OpenFile(filepath.Join(dataDir, "margin-note.log"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644); err == nil {
		a.logFile = f
	}
	atomic.StoreInt64(&a.lastReq, time.Now().UnixNano())
	return a, nil
}

func (a *app) Close() {
	if a.logFile != nil {
		_ = a.logFile.Close()
	}
}

func (a *app) browserDir() string {
	return filepath.Join(a.dataDir, "browser")
}

func (a *app) touch() {
	atomic.StoreInt64(&a.lastReq, time.Now().UnixNano())
}

func (a *app) lastActivity() time.Time {
	return time.Unix(0, atomic.LoadInt64(&a.lastReq))
}

func (a *app) logf(format string, args ...interface{}) {
	line := time.Now().Format("2006-01-02 15:04:05 ") + fmt.Sprintf(format, args...) + "\n"
	if a.logFile != nil {
		a.logMu.Lock()
		_, _ = a.logFile.WriteString(line)
		a.logMu.Unlock()
	}
}

func (a *app) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/__api/", a.handleAPI)
	mux.HandleFunc("/__book/", a.handleBook)
	mux.HandleFunc("/__bookdata/", a.handleBookData)
	mux.HandleFunc("/", a.handleStatic)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		a.touch()
		// 页面重新加载（GET 页面 / 资源）时撤销「告别」标记，避免刷新时把服务带下去
		if r.Method == http.MethodGet && r.URL.Path != "/__api/bye" {
			atomic.StoreInt64(&a.byeAt, 0)
		}
		w.Header().Set("X-Content-Type-Options", "nosniff")
		defer func() {
			if rec := recover(); rec != nil {
				a.logf("panic %s %s: %v\n%s", r.Method, r.URL.Path, rec, debug.Stack())
				writeJSON(w, http.StatusInternalServerError, map[string]interface{}{
					"ok": false, "error": fmt.Sprintf("服务内部错误：%v", rec),
				})
			}
		}()
		mux.ServeHTTP(w, r)
	})
}

// ---------------------------------------------------------------------------
// 静态资源（webassets 内嵌）
// ---------------------------------------------------------------------------

var mimeTypes = map[string]string{
	".html":  "text/html; charset=utf-8",
	".htm":   "text/html; charset=utf-8",
	".js":    "application/javascript; charset=utf-8",
	".mjs":   "application/javascript; charset=utf-8",
	".css":   "text/css; charset=utf-8",
	".json":  "application/json; charset=utf-8",
	".wasm":  "application/wasm",
	".pdf":   "application/pdf",
	".png":   "image/png",
	".jpg":   "image/jpeg",
	".jpeg":  "image/jpeg",
	".webp":  "image/webp",
	".svg":   "image/svg+xml",
	".ico":   "image/x-icon",
	".txt":   "text/plain; charset=utf-8",
	".onnx":  "application/octet-stream",
	".bcmap": "application/octet-stream",
	".pfb":   "application/octet-stream",
	".ttf":   "font/ttf",
	".woff2": "font/woff2",
}

func (a *app) handleStatic(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	up := r.URL.Path
	if strings.Contains(up, "..") || strings.Contains(up, "\\") {
		http.NotFound(w, r)
		return
	}
	if up == "/" || up == "" {
		up = "/index.html"
	}
	clean := path.Clean(up)
	name := "webassets" + clean
	data, err := webFS.ReadFile(name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	ext := strings.ToLower(path.Ext(name))
	ctype := mimeTypes[ext]
	if ctype == "" {
		ctype = "application/octet-stream"
	}
	w.Header().Set("Content-Type", ctype)
	w.Header().Set("Cache-Control", "no-cache")
	if ext == ".html" {
		html := string(data)
		if strings.Contains(html, "</head>") && !strings.Contains(html, "<script>window.MNDesktop=") {
			html = strings.Replace(html, "</head>",
				"<script>window.MNDesktop="+desktopInjectedJS+";</script>\n</head>", 1)
		}
		data = []byte(html)
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	if r.Method == http.MethodHead {
		w.WriteHeader(http.StatusOK)
		return
	}
	_, _ = w.Write(data)
}

// ---------------------------------------------------------------------------
// /__book/<id>.pdf —— Range 流式提供书库里的 PDF（与 Android 版接口一致）
// ---------------------------------------------------------------------------

func (a *app) handleBook(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	rest := strings.TrimPrefix(r.URL.Path, "/__book/")
	if !strings.HasSuffix(rest, ".pdf") {
		http.NotFound(w, r)
		return
	}
	id := strings.TrimSuffix(rest, ".pdf")
	if !validID(id) {
		http.Error(w, "invalid id", http.StatusBadRequest)
		return
	}
	f, err := openBookFile(a, id)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		http.Error(w, "stat failed", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/pdf")
	w.Header().Set("Accept-Ranges", "bytes")
	w.Header().Set("Cache-Control", "no-store")
	// ServeContent 负责 Range / If-Range / 416 / HEAD
	http.ServeContent(w, r, id+".pdf", st.ModTime(), f)
}

// bookRecord 是 library.json 里前端保存的单本书条目（只取服务端需要的字段）。
type bookRecord struct {
	ID     string `json:"id"`
	Title  string `json:"title"`
	Source string `json:"source"`
}

// libraryBook 从 library.json 里按 id 查书，返回它的 source（原 PDF 的绝对路径）。
func (a *app) libraryBook(id string) (bookRecord, bool) {
	b, err := os.ReadFile(filepath.Join(a.dataDir, "library.json"))
	if err != nil {
		return bookRecord{}, false
	}
	var doc struct {
		Books []bookRecord `json:"books"`
	}
	if json.Unmarshal(b, &doc) != nil {
		return bookRecord{}, false
	}
	for _, bk := range doc.Books {
		if bk.ID == id {
			return bk, true
		}
	}
	return bookRecord{}, false
}

// openBookFile 打开 /__book/<id>.pdf 对应的原 PDF：
// 优先按 library.json 里的引用路径直接读取原文件；旧版本复制到 data/books/<id>.pdf 的副本作为兼容回退。
func openBookFile(a *app, id string) (*os.File, error) {
	if bk, ok := a.libraryBook(id); ok && bk.Source != "" {
		return os.Open(bk.Source)
	}
	return os.Open(filepath.Join(a.booksDir, id+".pdf"))
}

// ---------------------------------------------------------------------------
// /__bookdata/<id> —— 每本书的笔记（摘录 / 脑图 / 涂鸦）JSON
// ---------------------------------------------------------------------------

func (a *app) handleBookData(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimPrefix(r.URL.Path, "/__bookdata/")
	if !validID(id) {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": "invalid id"})
		return
	}
	file := filepath.Join(a.notesDir, id+".json")
	switch r.Method {
	case http.MethodGet:
		b, err := os.ReadFile(file)
		if err != nil {
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.Header().Set("Cache-Control", "no-store")
			_, _ = io.WriteString(w, "{}")
			return
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = w.Write(b)
	case http.MethodPost, http.MethodPut:
		tmp := file + ".tmp"
		f, err := os.Create(tmp)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]interface{}{"ok": false, "error": err.Error()})
			return
		}
		_, copyErr := io.Copy(f, io.LimitReader(r.Body, 1<<30))
		closeErr := f.Close()
		if copyErr != nil || closeErr != nil {
			_ = os.Remove(tmp)
			writeJSON(w, http.StatusInternalServerError, map[string]interface{}{"ok": false, "error": "write failed"})
			return
		}
		if err := os.Rename(tmp, file); err != nil {
			_ = os.Remove(tmp)
			writeJSON(w, http.StatusInternalServerError, map[string]interface{}{"ok": false, "error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"ok": true})
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

// ---------------------------------------------------------------------------
// /__api/* —— 书架元数据、导入、导出、信息
// ---------------------------------------------------------------------------

func (a *app) handleAPI(w http.ResponseWriter, r *http.Request) {
	rest := strings.TrimPrefix(r.URL.Path, "/__api/")
	switch {
	case rest == "ping":
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"ok": true, "app": "MarginNote", "desktop": true, "version": appVersion,
		})
	case rest == "bye":
		// 页面关闭（pagehide）时用 sendBeacon 发来：通知服务可以退出了
		atomic.StoreInt64(&a.byeAt, time.Now().UnixNano())
		a.logf("bye")
		w.WriteHeader(http.StatusNoContent)
	case rest == "info":
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"ok": true, "app": "MarginNote", "version": appVersion,
			"dataDir": a.dataDir, "booksDir": a.booksDir, "exportsDir": a.exportsDir,
			"notesDir": a.notesDir,
		})
	case rest == "library":
		a.apiLibrary(w, r)
	case rest == "pick":
		a.apiPick(w, r)
	case rest == "import":
		a.apiImport(w, r)
	case rest == "translate":
		a.apiTranslate(w, r)
	case rest == "translate/engine":
		a.apiTranslateEngine(w, r)
	case rest == "translate/engine/test":
		a.apiTranslateEngineTest(w, r)
	case rest == "mineru":
		a.apiMineru(w, r)
	case rest == "mineru/test":
		a.apiMineruTest(w, r)
	case rest == "mineru/job":
		a.apiMineruJob(w, r)
	case rest == "proxy":
		a.apiProxy(w, r)
	case rest == "proxy/test":
		a.apiProxyTest(w, r)
	case rest == "export":
		a.apiExport(w, r)
	case strings.HasPrefix(rest, "book/"):
		a.apiDeleteBook(w, r, rest[len("book/"):])
	default:
		writeJSON(w, http.StatusNotFound, map[string]interface{}{"error": "not found"})
	}
}

func (a *app) apiLibrary(w http.ResponseWriter, r *http.Request) {
	if a.dataDir == "" {
		http.Error(w, "not ready", http.StatusServiceUnavailable)
		return
	}
	file := filepath.Join(a.dataDir, "library.json")
	switch r.Method {
	case http.MethodGet:
		b, err := os.ReadFile(file)
		if err != nil || len(bytes.TrimSpace(b)) == 0 {
			writeJSON(w, http.StatusOK, map[string]interface{}{
				"version": 1, "folders": []interface{}{}, "books": []interface{}{}, "lastBookId": nil,
			})
			return
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = w.Write(b)
	case http.MethodPost:
		body, err := io.ReadAll(io.LimitReader(r.Body, 32<<20))
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]interface{}{"ok": false})
			return
		}
		trimmed := bytes.TrimSpace(body)
		if len(trimmed) == 0 || !json.Valid(trimmed) {
			writeJSON(w, http.StatusBadRequest, map[string]interface{}{"ok": false, "error": "invalid json"})
			return
		}
		tmp := file + ".tmp"
		if err := os.WriteFile(tmp, trimmed, 0o644); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]interface{}{"ok": false, "error": err.Error()})
			return
		}
		if err := os.Rename(tmp, file); err != nil {
			_ = os.Remove(tmp)
			writeJSON(w, http.StatusInternalServerError, map[string]interface{}{"ok": false, "error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"ok": true})
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

// bookMeta 是登记成功后回给前端的书籍元数据。
type bookMeta struct {
	ID     string `json:"id"`
	Title  string `json:"title"`
	Size   int64  `json:"size"`
	Source string `json:"source,omitempty"`
}

var (
	errEmptyFile = errors.New("文件为空")
	errNotPDF    = errors.New("不是有效的 PDF 文件")
)

// registerPath 登记一个本地 PDF 引用（不复制文件）：校验存在、可读、是 PDF。
func (a *app) registerPath(src string) (bookMeta, error) {
	if strings.TrimSpace(src) == "" {
		return bookMeta{}, errors.New("路径为空")
	}
	abs, err := filepath.Abs(src)
	if err != nil {
		abs = src
	}
	st, err := os.Stat(abs)
	if err != nil {
		return bookMeta{}, errors.New("找不到文件：" + abs)
	}
	if st.IsDir() {
		return bookMeta{}, errors.New("不是文件：" + abs)
	}
	if st.Size() <= 0 {
		return bookMeta{}, errEmptyFile
	}
	f, err := os.Open(abs)
	if err != nil {
		return bookMeta{}, errors.New("无法读取文件：" + abs)
	}
	defer f.Close()
	head := make([]byte, 4096)
	n, _ := io.ReadFull(f, head)
	if n == 0 {
		return bookMeta{}, errEmptyFile
	}
	// 校验 PDF 头：常规文件前 1KB 内即可；少数文件头前有较长前缀，最多放宽到前 4KB
	if !bytes.Contains(bytes.ToLower(head[:n]), []byte("%pdf-")) {
		return bookMeta{}, errNotPDF
	}
	return bookMeta{
		ID:     "book_" + randomHex(6),
		Title:  filepath.Base(abs),
		Size:   st.Size(),
		Source: abs,
	}, nil
}

// importDiskFile 为命令行参数 / 文件管理器「打开方式」传入的 PDF 登记引用。
func (a *app) importDiskFile(src string) (bookMeta, error) {
	return a.registerPath(src)
}

// apiImport 登记本地路径引用：POST /__api/import?path=<绝对路径>（不复制文件）
func (a *app) apiImport(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	meta, err := a.registerPath(r.URL.Query().Get("path"))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": err.Error()})
		return
	}
	a.logf("register %s (%s, %d bytes) -> %s", meta.ID, meta.Title, meta.Size, meta.Source)
	writeJSON(w, http.StatusOK, meta)
}

// apiTranslate 直接把截图发给谷歌翻译（Lens 图片翻译，不做本地 OCR）；也兼容纯文本翻译。
func (a *app) apiTranslate(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var req struct {
		Image  string `json:"image"`
		Q      string `json:"q"`
		SL     string `json:"sl"`
		TL     string `json:"tl"`
		Engine string `json:"engine"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 12<<20)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"ok": false, "error": "无效的请求"})
		return
	}
	if strings.TrimSpace(req.Image) != "" {
		proxyURL := a.translateProxyURL()
		a.logf("image translate via proxy=%q", proxyURL)
		res, err := googleTranslateImage(req.Image, req.TL, proxyURL)
		if err != nil {
			err = friendlyTranslateError(err)
			a.logf("image translate failed (proxy=%q): %v", proxyURL, err)
			writeJSON(w, http.StatusBadGateway, map[string]interface{}{"ok": false, "error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, res)
		return
	}
	cfg := readTranslateEngineConfig(a.dataDir)
	engine := strings.TrimSpace(req.Engine)
	if engine == "" {
		engine = cfg.Engine
	}
	text, detected, err := translateTextWithEngine(cfg, engine, req.Q, req.SL, req.TL, a.translateProxyURL())
	if err != nil {
		a.logf("translate failed (engine=%s): %v", engine, err)
		writeJSON(w, http.StatusBadGateway, map[string]interface{}{"ok": false, "error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"ok": true, "text": text, "detected": detected, "engine": normalizeTranslateEngine(engine)})
}

// 谷歌图片翻译端点（可用环境变量覆盖，便于自定义或测试）
var (
	lensUploadURL  = envOr("MN_LENS_UPLOAD", "https://lens.google.com/v3/upload")
	lensResultBase = envOr("MN_LENS_RESULT", "https://lens.google.com/translatedimage")
)

func envOr(key, def string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return def
}

// googleTranslateImage 把截图二进制直传谷歌 Lens，再取 translatedimage 结果。
// 全程不在此端做 OCR，识别与翻译都由谷歌完成；proxyURL 为空时直连。
func googleTranslateImage(dataURL, tl, proxyURL string) (map[string]interface{}, error) {
	imgBytes, mimeType, err := decodeImageDataURL(dataURL)
	if err != nil {
		return nil, err
	}
	if tl == "" {
		tl = "zh-CN"
	}
	noRedirect, err := translateHTTPClient(proxyURL, true)
	if err != nil {
		return nil, err
	}
	filename := "image.png"
	if mimeType == "image/jpeg" {
		filename = "image.jpg"
	} else if mimeType == "image/webp" {
		filename = "image.webp"
	}
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	fw, err := mw.CreateFormFile("encoded_image", filename)
	if err != nil {
		return nil, err
	}
	if _, err := fw.Write(imgBytes); err != nil {
		return nil, err
	}
	if err := mw.Close(); err != nil {
		return nil, err
	}
	uploadReq, err := http.NewRequest(http.MethodPost, lensUploadURL, &buf)
	if err != nil {
		return nil, err
	}
	uploadReq.Header.Set("Content-Type", mw.FormDataContentType())
	uploadReq.Header.Set("User-Agent", "Mozilla/5.0")
	uploadReq.Header.Set("Referer", "https://lens.google.com/")
	upResp, err := noRedirect.Do(uploadReq)
	if err != nil {
		return nil, errors.New("无法连接谷歌图片翻译：" + err.Error())
	}
	_ = upResp.Body.Close()
	if upResp.StatusCode != http.StatusFound && upResp.StatusCode != http.StatusSeeOther && upResp.StatusCode != http.StatusTemporaryRedirect {
		return nil, fmt.Errorf("谷歌图片上传返回 HTTP %d（需能访问 Google 的网络）", upResp.StatusCode)
	}
	loc, err := upResp.Location()
	if err != nil || loc == nil {
		return nil, errors.New("谷歌图片翻译未返回会话地址")
	}
	q := loc.Query()
	vsrid := q.Get("vsrid")
	gsession := q.Get("gsessionid")
	if vsrid == "" || gsession == "" {
		return nil, errors.New("谷歌图片翻译未返回有效会话，请检查网络或稍后重试")
	}
	params := url.Values{}
	params.Set("vsrid", vsrid)
	params.Set("gsessionid", gsession)
	params.Set("sl", "auto")
	params.Set("tl", tl)
	params.Set("se", "1")
	params.Set("ib", "1")
	resultReq, err := http.NewRequest(http.MethodGet, lensResultBase+"?"+params.Encode(), nil)
	if err != nil {
		return nil, err
	}
	resultReq.Header.Set("User-Agent", "Mozilla/5.0")
	resultReq.Header.Set("Referer", "https://lens.google.com/")
	client, err := translateHTTPClient(proxyURL, false)
	if err != nil {
		return nil, err
	}
	resResp, err := client.Do(resultReq)
	if err != nil {
		return nil, errors.New("无法读取谷歌翻译结果：" + err.Error())
	}
	defer resResp.Body.Close()
	if resResp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("谷歌图片翻译返回 HTTP %d", resResp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resResp.Body, 8<<20))
	if err != nil {
		return nil, err
	}
	body = bytes.TrimSpace(bytes.TrimPrefix(body, []byte(")]}'")))
	var data map[string]interface{}
	if err := json.Unmarshal(body, &data); err != nil {
		return nil, errors.New("谷歌图片翻译返回了无法解析的结果")
	}
	text := lensString(data, "translatedTextFull", "translatedText", "translatedTextPlain")
	source := lensString(data, "originalTextFull", "originalText")
	detected := lensString(data, "originalContentLanguage", "sourceLanguage")
	if text == "" {
		return nil, errors.New("谷歌未从截图中识别出可翻译的文字，请框选更清晰、更大的区域")
	}
	out := map[string]interface{}{
		"ok": true, "text": text, "source": source, "detected": detected,
	}
	if img := normalizeLensImageURL(lensString(data, "imageUrl", "translatedImageUrl")); img != "" {
		out["translatedImage"] = img
	}
	return out, nil
}

func decodeImageDataURL(s string) ([]byte, string, error) {
	idx := strings.Index(s, ",")
	if !strings.HasPrefix(s, "data:image/") || idx < 0 {
		return nil, "", errors.New("截图格式无效")
	}
	meta := strings.ToLower(s[:idx])
	mimeType := "image/png"
	if strings.Contains(meta, "image/jpeg") || strings.Contains(meta, "image/jpg") {
		mimeType = "image/jpeg"
	} else if strings.Contains(meta, "image/webp") {
		mimeType = "image/webp"
	}
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(s[idx+1:]))
	if err != nil || len(raw) < 16 || len(raw) > 8<<20 {
		return nil, "", errors.New("截图数据为空或超过 8MB")
	}
	return raw, mimeType, nil
}

func lensString(data map[string]interface{}, keys ...string) string {
	for _, k := range keys {
		if v, ok := data[k].(string); ok {
			if s := strings.TrimSpace(v); s != "" {
				return s
			}
		}
	}
	return ""
}

// normalizeLensImageURL 兼容 Google 返回的 data URI 或嵌套 base64 字符串。
func normalizeLensImageURL(s string) string {
	if s == "" {
		return ""
	}
	if strings.HasPrefix(s, "data:image/") && strings.Contains(s, "base64,") {
		return s
	}
	for _, dec := range []*base64.Encoding{base64.StdEncoding, base64.RawStdEncoding, base64.URLEncoding} {
		raw, err := dec.DecodeString(strings.TrimSpace(s))
		if err != nil {
			continue
		}
		text := string(raw)
		if i := strings.Index(text, "data:image/"); i >= 0 {
			return strings.TrimSpace(text[i:])
		}
		if len(raw) > 16 && (bytes.HasPrefix(raw, []byte("\x89PNG")) || bytes.HasPrefix(raw, []byte("\xff\xd8\xff"))) {
			mime := "image/jpeg"
			if raw[0] == 0x89 {
				mime = "image/png"
			}
			return "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(raw)
		}
	}
	return ""
}

// googleTextURL 谷歌文本翻译端点（可用环境变量覆盖，便于测试/自定义）。
var googleTextURL = envOr("MN_GOOGLE_TEXT", "https://translate.googleapis.com/translate_a/single")

// googleTranslate 逐块请求 translate.googleapis.com，避免长文本超出 GET URL 限制。
// proxyURL 为空时走系统/环境探测到的代理（与图片翻译一致）。
func googleTranslate(q, sl, tl, proxyURL string) (string, string, error) {
	q = strings.TrimSpace(q)
	if q == "" {
		return "", "", errors.New("没有可翻译的文字")
	}
	if sl == "" {
		sl = "auto"
	}
	if tl == "" {
		tl = "zh-CN"
	}
	chunks := splitTranslateChunks(q, 1400)
	client, err := translateHTTPClient(proxyURL, false)
	if err != nil {
		return "", "", err
	}
	var out strings.Builder
	detected := ""
	for _, chunk := range chunks {
		params := url.Values{}
		params.Set("client", "gtx")
		params.Set("sl", sl)
		params.Set("tl", tl)
		params.Set("dt", "t")
		params.Set("q", chunk)
		req, err := http.NewRequest(http.MethodGet, googleTextURL+"?"+params.Encode(), nil)
		if err != nil {
			return "", "", err
		}
		req.Header.Set("User-Agent", "Mozilla/5.0")
		resp, err := client.Do(req)
		if err != nil {
			return "", "", errors.New("无法连接谷歌翻译：" + err.Error())
		}
		if resp.Request != nil && resp.Request.URL != nil && strings.Contains(resp.Request.URL.Path, "/sorry/") {
			_ = resp.Body.Close()
			return "", "", errors.New("谷歌翻译暂不可用（网络受限或被限流），请检查网络或稍后重试")
		}
		if resp.StatusCode != http.StatusOK {
			_ = resp.Body.Close()
			return "", "", fmt.Errorf("谷歌翻译返回 HTTP %d", resp.StatusCode)
		}
		body, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
		_ = resp.Body.Close()
		if err != nil {
			return "", "", err
		}
		var raw []interface{}
		if err := json.Unmarshal(body, &raw); err != nil || len(raw) == 0 {
			return "", "", errors.New("谷歌翻译暂不可用（网络受限或被限流）")
		}
		if segs, ok := raw[0].([]interface{}); ok {
			for _, seg := range segs {
				arr, ok := seg.([]interface{})
				if !ok || len(arr) == 0 {
					continue
				}
				if s, ok := arr[0].(string); ok {
					out.WriteString(s)
				}
			}
		}
		if detected == "" && len(raw) > 2 {
			if s, ok := raw[2].(string); ok {
				detected = s
			}
		}
	}
	if strings.TrimSpace(out.String()) == "" {
		return "", "", errors.New("谷歌翻译未返回译文")
	}
	return out.String(), detected, nil
}

func splitTranslateChunks(s string, limit int) []string {
	if len([]rune(s)) <= limit {
		return []string{s}
	}
	var out []string
	var buf strings.Builder
	for _, line := range strings.Split(s, "\n") {
		runes := []rune(line)
		for len(runes) > limit {
			if buf.Len() > 0 {
				out = append(out, strings.TrimSpace(buf.String()))
				buf.Reset()
			}
			out = append(out, string(runes[:limit]))
			runes = runes[limit:]
		}
		if len(runes) > 0 {
			if buf.Len()+len(runes) > limit {
				out = append(out, strings.TrimSpace(buf.String()))
				buf.Reset()
			}
			buf.WriteString(string(runes))
			buf.WriteByte('\n')
		}
	}
	if strings.TrimSpace(buf.String()) != "" {
		out = append(out, strings.TrimSpace(buf.String()))
	}
	return out
}

// apiPick 弹出系统文件选择框（可多选 PDF），逐个登记引用并返回元数据。
func (a *app) apiPick(w http.ResponseWriter, r *http.Request) {
	defer func() {
		if rec := recover(); rec != nil {
			a.logf("panic in apiPick: %v\n%s", rec, debug.Stack())
			writeJSON(w, http.StatusInternalServerError, map[string]interface{}{
				"books": []bookMeta{}, "errors": []string{fmt.Sprintf("文件选择框异常：%v", rec)},
			})
		}
	}()
	if r.Method != http.MethodPost && r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	a.pickMu.Lock()
	paths, err := pickPDFPaths()
	a.pickMu.Unlock()
	if err != nil {
		a.logf("pick dialog failed: %v", err)
		writeJSON(w, http.StatusInternalServerError, map[string]interface{}{
			"books": []bookMeta{}, "errors": []string{err.Error()},
		})
		return
	}
	books := make([]bookMeta, 0, len(paths))
	errs := make([]string, 0)
	for _, p := range paths {
		meta, e := a.registerPath(p)
		if e != nil {
			errs = append(errs, filepath.Base(p)+"："+e.Error())
			continue
		}
		books = append(books, meta)
	}
	a.logf("pick %d path(s), registered %d", len(paths), len(books))
	writeJSON(w, http.StatusOK, map[string]interface{}{"books": books, "errors": errs})
}

// apiDeleteBook 删除书的笔记数据与旧版内部副本：DELETE /__api/book/<id>
// 只存引用的书不会动用户的原 PDF 文件。
func (a *app) apiDeleteBook(w http.ResponseWriter, r *http.Request, id string) {
	if r.Method != http.MethodDelete && r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if !validID(id) {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"ok": false, "error": "invalid id"})
		return
	}
	_ = os.Remove(filepath.Join(a.booksDir, id+".pdf"))
	_ = os.Remove(filepath.Join(a.notesDir, id+".json"))
	_ = os.Remove(filepath.Join(a.notesDir, id+".json.tmp"))
	a.logf("delete %s", id)
	writeJSON(w, http.StatusOK, map[string]interface{}{"ok": true})
}

// apiExport 把前端导出的 HTML / JSON / PDF 写到数据目录的 exports 文件夹
func (a *app) apiExport(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	name := cleanName(r.URL.Query().Get("name"))
	if name == "" {
		name = "margin_note_export"
	}
	if err := os.MkdirAll(a.exportsDir, 0o755); err != nil {
		writeJSON(w, http.StatusOK, map[string]interface{}{"ok": false, "error": err.Error()})
		return
	}
	target := uniquePath(a.exportsDir, name)
	f, err := os.Create(target)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]interface{}{"ok": false, "error": err.Error()})
		return
	}
	_, copyErr := io.Copy(f, io.LimitReader(r.Body, 2<<30))
	closeErr := f.Close()
	if copyErr != nil || closeErr != nil {
		_ = os.Remove(target)
		writeJSON(w, http.StatusOK, map[string]interface{}{"ok": false, "error": "写入失败"})
		return
	}
	abs, _ := filepath.Abs(target)
	a.logf("export %s", abs)
	writeJSON(w, http.StatusOK, map[string]interface{}{"ok": true, "path": abs})
}

// uniquePath 处理同名文件：foo.pdf → foo (1).pdf → foo (2).pdf
func uniquePath(dir, name string) string {
	ext := filepath.Ext(name)
	base := strings.TrimSuffix(name, ext)
	candidate := filepath.Join(dir, name)
	for i := 1; ; i++ {
		if _, err := os.Stat(candidate); os.IsNotExist(err) {
			return candidate
		}
		candidate = filepath.Join(dir, fmt.Sprintf("%s (%d)%s", base, i, ext))
	}
}

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

var idRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

func validID(id string) bool {
	return idRe.MatchString(id)
}

func randomHex(nBytes int) string {
	b := make([]byte, nBytes)
	if _, err := rand.Read(b); err != nil {
		return strconv.FormatInt(time.Now().UnixNano(), 36)
	}
	return hex.EncodeToString(b)
}

// cleanName 把用户提供的文件名清理成安全的单段文件名（去掉路径与 Windows 非法字符）。
func cleanName(name string) string {
	name = strings.TrimSpace(name)
	if name == "" {
		return ""
	}
	name = strings.ReplaceAll(name, "\\", "/")
	if i := strings.LastIndex(name, "/"); i >= 0 {
		name = name[i+1:]
	}
	var b strings.Builder
	for _, r := range name {
		if r < 32 {
			continue
		}
		if strings.ContainsRune(`<>:"|?*`, r) {
			continue
		}
		b.WriteRune(r)
	}
	out := strings.Trim(strings.TrimSpace(b.String()), ".")
	if out == "" {
		return ""
	}
	rs := []rune(out)
	if len(rs) > 120 {
		out = string(rs[:120])
	}
	return out
}

func writeJSON(w http.ResponseWriter, code int, v interface{}) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}
