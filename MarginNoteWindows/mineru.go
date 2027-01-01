package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

// MinerU 高精度 PDF → Markdown 引擎（桌面端）。
// 优先顺序：设置里填写的 mineru-kit / mineru / magic-pdf 命令 → 随安装包内置的
// mineru-runtime（嵌入式 Python + MinerU 4.x + basic/standard 模型，离线可用）→ PATH 自动探测。
// 都不可用、未启用或解析失败时，前端会自动回退到内置 pdf2md.js。

type mineruConfig struct {
	Enabled    bool   `json:"enabled"`
	Command    string `json:"command"`    // 可选：mineru-kit / mineru / magic-pdf 可执行文件（或含参数的命令行）
	Tier       string `json:"tier"`       // MinerU 4.x 档位：auto / flash / basic / standard / advanced
	TimeoutMin int    `json:"timeoutMin"` // 单次解析超时（分钟）
}

func defaultMineruConfig() mineruConfig {
	return mineruConfig{Enabled: true, Command: "", Tier: "standard", TimeoutMin: 60}
}

func normalizeMineruTier(t string) string {
	switch strings.ToLower(strings.TrimSpace(t)) {
	case "auto", "flash", "basic", "standard", "advanced":
		return strings.ToLower(strings.TrimSpace(t))
	default:
		return "standard"
	}
}

func normalizeMineruConfig(cfg mineruConfig) mineruConfig {
	cfg.Command = strings.TrimSpace(cfg.Command)
	cfg.Tier = normalizeMineruTier(cfg.Tier)
	if cfg.TimeoutMin <= 0 {
		cfg.TimeoutMin = 60
	}
	if cfg.TimeoutMin < 5 {
		cfg.TimeoutMin = 5
	}
	if cfg.TimeoutMin > 360 {
		cfg.TimeoutMin = 360
	}
	return cfg
}

func mineruConfigPath(dataDir string) string {
	return filepath.Join(dataDir, "mineru.json")
}

func readMineruConfig(dataDir string) mineruConfig {
	cfg := defaultMineruConfig()
	raw, err := os.ReadFile(mineruConfigPath(dataDir))
	if err != nil {
		return cfg
	}
	_ = json.Unmarshal(raw, &cfg)
	return normalizeMineruConfig(cfg)
}

func writeMineruConfig(dataDir string, cfg mineruConfig) error {
	cfg = normalizeMineruConfig(cfg)
	raw, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	path := mineruConfigPath(dataDir)
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

// ---------------------------------------------------------------------------
// 探测 MinerU 可执行文件
// ---------------------------------------------------------------------------

type mineruTarget struct {
	Exe        string
	Extra      []string // 配置里写在程序名之后的固定参数
	Kind       string   // kit | mineru | magic
	RuntimeDir string   // 非空表示使用随安装包内置的 MinerU 运行时（mineru-runtime 目录）
}

type mineruDetect struct {
	Available bool   `json:"available"`
	Kind      string `json:"kind,omitempty"`
	Builtin   bool   `json:"builtin,omitempty"`
	Command   string `json:"command,omitempty"`
	Version   string `json:"version,omitempty"`
	Message   string `json:"message"`
}

var mineruVersionRe = regexp.MustCompile(`\d+\.\d+(?:\.\d+)?`)

// mineruVersionNumRe 从 “MinerU version: 4.5.7” 这类输出里只取出数字版本号。
var mineruVersionNumRe = regexp.MustCompile(`(?i)mineru\s*version\s*[:：]?\s*(\d+\.\d+(?:\.\d+)?)`)

// splitCommandLine 按空格拆分命令行，支持双引号包裹含空格的路径；
// 若整串本身就是一个存在的文件路径（例如带空格但未加引号），直接作为一个参数。
func splitCommandLine(s string) []string {
	s = strings.TrimSpace(s)
	if s == "" {
		return nil
	}
	if st, err := os.Stat(s); err == nil && !st.IsDir() {
		return []string{s}
	}
	var out []string
	var buf strings.Builder
	inQuote := false
	started := false
	for _, r := range s {
		if r == '"' {
			inQuote = !inQuote
			started = true
			continue
		}
		if !inQuote && (r == ' ' || r == '\t') {
			if started {
				out = append(out, buf.String())
				buf.Reset()
				started = false
			}
			continue
		}
		buf.WriteRune(r)
		started = true
	}
	if started {
		out = append(out, buf.String())
	}
	return out
}

func mineruExeNames(base string) []string {
	if isWindows() {
		return []string{base + ".exe", base + ".cmd", base + ".bat", base}
	}
	return []string{base}
}

func mineruLookExecutable(token string) string {
	t := strings.TrimSpace(strings.Trim(token, `"`))
	if t == "" {
		return ""
	}
	if st, err := os.Stat(t); err == nil {
		if st.IsDir() {
			return ""
		}
		return t
	}
	if lp, err := exec.LookPath(t); err == nil {
		return lp
	}
	return ""
}

// mineruFromDir 在指定目录里按优先级找可执行文件（用于用户直接填了虚拟环境的 Scripts 目录）。
func mineruFromDir(dir string) string {
	for _, base := range []string{"mineru-kit", "mineru", "magic-pdf"} {
		for _, n := range mineruExeNames(base) {
			p := filepath.Join(dir, n)
			if st, err := os.Stat(p); err == nil && !st.IsDir() {
				return p
			}
		}
	}
	return ""
}

func mineruSibling(exe, base string) string {
	dir := filepath.Dir(exe)
	for _, n := range mineruExeNames(base) {
		p := filepath.Join(dir, n)
		if st, err := os.Stat(p); err == nil && !st.IsDir() {
			return p
		}
	}
	return ""
}

func mineruKind(exe string, extra []string) string {
	joined := strings.ToLower(filepath.Base(exe) + " " + strings.Join(extra, " "))
	switch {
	case strings.Contains(joined, "mineru-kit"), strings.Contains(joined, "mineru_kit"):
		return "kit"
	case strings.Contains(joined, "magic-pdf"), strings.Contains(joined, "magic_pdf"):
		return "magic"
	case strings.Contains(joined, "mineru"):
		return "mineru"
	}
	return "kit"
}

// builtinMineruRuntime 查找随安装包分发的内置 MinerU 运行时。
// 目录结构：mineru-runtime/{python, home, mineru_kit.py}，
// 其中 python 为嵌入式 Python 3.12 + site-packages（MinerU 4.5 及其依赖），
// home/models 内置 basic 与 standard 档模型（ONNX 小模型 + 1.2B GGUF VLM）。
// 也可通过环境变量 MN_MINERU_RUNTIME 指定运行时目录（调试/便携用途）。
type builtinMineru struct {
	Dir    string
	Python string
	Script string
	Home   string
}

func builtinMineruRuntime() (builtinMineru, bool) {
	var roots []string
	if v := strings.TrimSpace(os.Getenv("MN_MINERU_RUNTIME")); v != "" {
		roots = append(roots, v)
	}
	if exe, err := os.Executable(); err == nil {
		if real, e := filepath.EvalSymlinks(exe); e == nil {
			exe = real
		}
		dir := filepath.Dir(exe)
		roots = append(roots,
			filepath.Join(dir, "mineru-runtime"),
			filepath.Join(dir, "..", "Resources", "mineru-runtime"), // macOS .app 预留
		)
	}
	for _, root := range roots {
		root = filepath.Clean(root)
		script := filepath.Join(root, "mineru_kit.py")
		home := filepath.Join(root, "home")
		models := filepath.Join(home, "models")
		if st, err := os.Stat(script); err != nil || st.IsDir() {
			continue
		}
		if st, err := os.Stat(models); err != nil || !st.IsDir() {
			continue
		}
		var candidates []string
		if isWindows() {
			candidates = []string{filepath.Join(root, "python", "python.exe")}
		} else {
			candidates = []string{
				filepath.Join(root, "python", "bin", "python3"),
				filepath.Join(root, "python", "python3"),
				filepath.Join(root, "python", "python"),
			}
		}
		for _, py := range candidates {
			if st, err := os.Stat(py); err == nil && !st.IsDir() {
				return builtinMineru{Dir: root, Python: py, Script: script, Home: home}, true
			}
		}
	}
	return builtinMineru{}, false
}

// mineruEnv 构造调用 MinerU 子进程的环境变量；内置运行时强制离线使用随包模型。
func mineruEnv(runtimeDir string) []string {
	env := append(os.Environ(),
		"PYTHONUTF8=1",
		"PYTHONIOENCODING=utf-8",
		"PYTHONUNBUFFERED=1",
		"MINERU_TELEMETRY_DISABLED=1",
	)
	if runtimeDir != "" {
		env = append(env,
			"MINERU_HOME="+filepath.Join(runtimeDir, "home"),
			"MINERU_MODEL_SOURCE=local",
			"MINERU_MODEL_SMALL_BACKEND=onnx",
			"MINERU_MODEL_VLM_ENGINE=llama-cpp",
			"HF_HUB_OFFLINE=1",
		)
	}
	return env
}

// resolveMineruTarget 解析出实际要执行的程序：用户配置优先，其次内置运行时，最后在 PATH 里自动探测。
func resolveMineruTarget(cfg mineruConfig) (mineruTarget, error) {
	if strings.TrimSpace(cfg.Command) != "" {
		tokens := splitCommandLine(cfg.Command)
		if len(tokens) == 0 {
			return mineruTarget{}, errors.New("MinerU 路径为空")
		}
		first := strings.Trim(tokens[0], `"`)
		if st, err := os.Stat(first); err == nil && st.IsDir() {
			found := mineruFromDir(first)
			if found == "" {
				return mineruTarget{}, errors.New("目录里找不到 mineru-kit / mineru / magic-pdf：" + first)
			}
			return mineruTarget{Exe: found, Kind: mineruKind(found, nil)}, nil
		}
		exe := mineruLookExecutable(first)
		if exe == "" {
			return mineruTarget{}, errors.New("找不到配置的 MinerU 程序：" + first)
		}
		extra := tokens[1:]
		if mineruKind(exe, extra) == "mineru" {
			if sib := mineruSibling(exe, "mineru-kit"); sib != "" {
				return mineruTarget{Exe: sib, Extra: extra, Kind: "kit"}, nil
			}
		}
		return mineruTarget{Exe: exe, Extra: extra, Kind: mineruKind(exe, extra)}, nil
	}
	if rt, ok := builtinMineruRuntime(); ok {
		return mineruTarget{Exe: rt.Python, Extra: []string{rt.Script}, Kind: "kit", RuntimeDir: rt.Dir}, nil
	}
	if p := mineruLookExecutable("mineru-kit"); p != "" {
		return mineruTarget{Exe: p, Kind: "kit"}, nil
	}
	if p := mineruLookExecutable("mineru"); p != "" {
		if sib := mineruSibling(p, "mineru-kit"); sib != "" {
			return mineruTarget{Exe: sib, Kind: "kit"}, nil
		}
		return mineruTarget{Exe: p, Kind: "mineru"}, nil
	}
	if p := mineruLookExecutable("magic-pdf"); p != "" {
		return mineruTarget{Exe: p, Kind: "magic"}, nil
	}
	return mineruTarget{}, errors.New("未在 PATH 中找到 mineru-kit / mineru / magic-pdf")
}

// probeMineruVersion 尝试读取版本号（失败不影响可用性判断）。
func probeMineruVersion(exe string, extra []string, runtimeDir string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	for _, flag := range []string{"--version", "-v"} {
		cmd := exec.CommandContext(ctx, exe, append(append([]string{}, extra...), flag)...)
		cmd.Env = mineruEnv(runtimeDir)
		hideCommandWindow(cmd)
		var buf bytes.Buffer
		cmd.Stdout = &buf
		cmd.Stderr = &buf
		if err := cmd.Run(); err != nil {
			continue
		}
		for _, ln := range strings.Split(buf.String(), "\n") {
			ln = strings.TrimSpace(ln)
			if ln == "" || len(ln) >= 200 || !mineruVersionRe.MatchString(ln) {
				continue
			}
			if m := mineruVersionNumRe.FindStringSubmatch(ln); len(m) == 2 {
				return m[1]
			}
			return ln
		}
	}
	return ""
}

func detectMineru(cfg mineruConfig, withVersion bool) mineruDetect {
	t, err := resolveMineruTarget(cfg)
	if err != nil {
		return mineruDetect{
			Available: false,
			Message:   "未检测到 MinerU：" + err.Error() + "。请先安装 MinerU（pip install -U \"mineru>=4.0,<5\"），或在设置里填写 mineru-kit.exe 的完整路径。",
		}
	}
	d := mineruDetect{Available: true, Kind: t.Kind, Builtin: t.RuntimeDir != "", Command: t.Exe}
	if t.RuntimeDir != "" {
		d.Command = t.RuntimeDir
	}
	if withVersion {
		d.Version = probeMineruVersion(t.Exe, t.Extra, t.RuntimeDir)
	}
	label := map[string]string{
		"kit":    "mineru-kit（MinerU 4.x）",
		"mineru": "mineru",
		"magic":  "magic-pdf（MinerU 1.x）",
	}[t.Kind]
	where := t.Exe
	if t.RuntimeDir != "" {
		label = "内置 MinerU 运行时"
		where = t.RuntimeDir
	}
	if d.Version != "" {
		d.Message = "已检测到 " + label + "：" + d.Version + "（" + where + "）"
	} else {
		d.Message = "已检测到 " + label + "：" + where
	}
	return d
}

func (a *app) mineruDetectCached(cfg mineruConfig, force bool) mineruDetect {
	a.detectMu.Lock()
	defer a.detectMu.Unlock()
	key := cfg.Command
	if !force && key == a.detectKey && !a.detectAt.IsZero() && time.Since(a.detectAt) < 30*time.Second {
		return a.detectVal
	}
	d := detectMineru(cfg, true)
	a.detectKey, a.detectVal, a.detectAt = key, d, time.Now()
	return d
}

func (a *app) invalidateMineruDetect() {
	a.detectMu.Lock()
	a.detectKey = "\x00"
	a.detectAt = time.Time{}
	a.detectMu.Unlock()
}

// ---------------------------------------------------------------------------
// HTTP 接口
// ---------------------------------------------------------------------------

// GET  /__api/mineru        读取 MinerU 配置与探测结果
// POST /__api/mineru        保存配置（可只传部分字段）并返回最新探测结果
func (a *app) apiMineru(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		cfg := readMineruConfig(a.dataDir)
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"ok":     true,
			"config": cfg,
			"detect": a.mineruDetectCached(cfg, false),
		})
	case http.MethodPost:
		var req struct {
			Enabled    *bool   `json:"enabled"`
			Command    *string `json:"command"`
			Tier       *string `json:"tier"`
			TimeoutMin *int    `json:"timeoutMin"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]interface{}{"ok": false, "error": "无效的请求"})
			return
		}
		cfg := readMineruConfig(a.dataDir)
		if req.Enabled != nil {
			cfg.Enabled = *req.Enabled
		}
		if req.Command != nil {
			cfg.Command = *req.Command
		}
		if req.Tier != nil {
			cfg.Tier = *req.Tier
		}
		if req.TimeoutMin != nil {
			cfg.TimeoutMin = *req.TimeoutMin
		}
		if err := writeMineruConfig(a.dataDir, cfg); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]interface{}{"ok": false, "error": "保存 MinerU 设置失败：" + err.Error()})
			return
		}
		cfg = readMineruConfig(a.dataDir)
		a.invalidateMineruDetect()
		d := a.mineruDetectCached(cfg, true)
		a.logf("mineru config saved: enabled=%v command=%q tier=%s available=%v", cfg.Enabled, cfg.Command, cfg.Tier, d.Available)
		writeJSON(w, http.StatusOK, map[string]interface{}{"ok": true, "config": cfg, "detect": d})
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

// POST /__api/mineru/test 用请求里（未保存也可）的配置检测 MinerU 环境
func (a *app) apiMineruTest(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var req struct {
		Enabled    *bool   `json:"enabled"`
		Command    *string `json:"command"`
		Tier       *string `json:"tier"`
		TimeoutMin *int    `json:"timeoutMin"`
	}
	_ = json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&req)
	cfg := readMineruConfig(a.dataDir)
	if req.Command != nil {
		cfg.Command = *req.Command
	}
	if req.Tier != nil {
		cfg.Tier = *req.Tier
	}
	d := detectMineru(normalizeMineruConfig(cfg), true)
	writeJSON(w, http.StatusOK, map[string]interface{}{"ok": true, "detect": d})
}

// ---------------------------------------------------------------------------
// 解析任务
// ---------------------------------------------------------------------------

type mineruJob struct {
	ID       string
	Tier     string
	Status   string // running | done | error
	Phase    string
	Log      string
	Markdown string
	Error    string
	Started  time.Time
	Finished time.Time
	mu       sync.Mutex
}

func (j *mineruJob) snapshot() map[string]interface{} {
	j.mu.Lock()
	defer j.mu.Unlock()
	elapsed := time.Since(j.Started).Seconds()
	if !j.Finished.IsZero() {
		elapsed = j.Finished.Sub(j.Started).Seconds()
	}
	out := map[string]interface{}{
		"ok":      true,
		"jobId":   j.ID,
		"status":  j.Status,
		"phase":   j.Phase,
		"logTail": j.Log,
		"tier":    j.Tier,
		"engine":  "mineru",
		"elapsed": int(elapsed + 0.5),
	}
	switch j.Status {
	case "done":
		out["markdown"] = j.Markdown
		out["stats"] = map[string]interface{}{
			"chars":  len([]rune(j.Markdown)),
			"engine": "mineru",
			"tier":   j.Tier,
		}
	case "error":
		out["error"] = j.Error
	}
	return out
}

// POST /__api/mineru/job  {bookId}    启动解析任务，返回 jobId
// GET  /__api/mineru/job?id=<jobId>   轮询任务状态 / 取回 Markdown
func (a *app) apiMineruJob(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		id := strings.TrimSpace(r.URL.Query().Get("id"))
		a.mineruMu.Lock()
		job := a.mineruJobs[id]
		a.mineruMu.Unlock()
		if job == nil {
			writeJSON(w, http.StatusNotFound, map[string]interface{}{"ok": false, "error": "任务不存在或已过期"})
			return
		}
		writeJSON(w, http.StatusOK, job.snapshot())
	case http.MethodPost:
		var req struct {
			BookID string `json:"bookId"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]interface{}{"ok": false, "error": "无效的请求"})
			return
		}
		bookID := strings.TrimSpace(req.BookID)
		if !validID(bookID) {
			writeJSON(w, http.StatusBadRequest, map[string]interface{}{"ok": false, "error": "无效的书籍 ID"})
			return
		}
		pdfPath := ""
		if bk, ok := a.libraryBook(bookID); ok && strings.TrimSpace(bk.Source) != "" {
			pdfPath = bk.Source
		} else {
			pdfPath = filepath.Join(a.booksDir, bookID+".pdf")
		}
		if st, err := os.Stat(pdfPath); err != nil || st.IsDir() {
			writeJSON(w, http.StatusBadRequest, map[string]interface{}{"ok": false, "error": "找不到这本书的 PDF 文件（原文件可能已被移动或删除）"})
			return
		}
		cfg := readMineruConfig(a.dataDir)
		target, err := resolveMineruTarget(cfg)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]interface{}{"ok": false, "error": "未检测到 MinerU：" + err.Error()})
			return
		}
		job := &mineruJob{
			ID:      "mj_" + randomHex(8),
			Tier:    cfg.Tier,
			Status:  "running",
			Phase:   "准备解析…",
			Started: time.Now(),
		}
		a.mineruMu.Lock()
		for k, j := range a.mineruJobs {
			j.mu.Lock()
			old := !j.Finished.IsZero() && time.Since(j.Finished) > 20*time.Minute
			j.mu.Unlock()
			if old {
				delete(a.mineruJobs, k)
			}
		}
		if a.mineruJobs == nil {
			a.mineruJobs = map[string]*mineruJob{}
		}
		a.mineruJobs[job.ID] = job
		a.mineruMu.Unlock()
		a.logf("mineru job %s started: book=%s tier=%s exe=%s", job.ID, bookID, cfg.Tier, target.Exe)
		go a.runMineruJob(job, cfg, target, pdfPath)
		writeJSON(w, http.StatusOK, map[string]interface{}{"ok": true, "jobId": job.ID, "tier": cfg.Tier})
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

type mineruAttempt struct {
	args    []string
	outFile string // kit / doclib 已知输出文件
	outDir  string // 旧版输出目录（需要递归查找 .md）
}

func mineruAttempts(target mineruTarget, input, workDir, tier string) []mineruAttempt {
	base := append([]string{}, target.Extra...)
	mk := func(extra ...string) []string {
		out := append([]string{}, base...)
		return append(out, extra...)
	}
	legacyArgs := func(dir string) []string {
		return mk("-p", input, "-o", dir, "-m", "auto", "-l", "ch", "-d", "cpu", "-f", "true", "-t", "true")
	}
	// MinerU 4.x 不接受 --tier auto（由客户端/服务端自行选择档位），此时不传该参数。
	kitArgs := []string{"parse", input, "-o", filepath.Join(workDir, "kit.md")}
	if tier != "" && tier != "auto" {
		kitArgs = append(kitArgs, "--tier", tier)
	}
	kit := mineruAttempt{
		args:    mk(kitArgs...),
		outFile: filepath.Join(workDir, "kit.md"),
	}
	doclib := mineruAttempt{
		args:    mk("parse", input, "--pages", "all", "-o", filepath.Join(workDir, "doclib.md"), "--wait", "600"),
		outFile: filepath.Join(workDir, "doclib.md"),
	}
	dirA := filepath.Join(workDir, "out-a")
	dirB := filepath.Join(workDir, "out-b")
	legacyA := mineruAttempt{args: legacyArgs(dirA), outDir: dirA}
	legacyB := mineruAttempt{args: mk("-p", input, "-o", dirB, "-b", "pipeline", "-l", "ch", "-f", "true", "-t", "true"), outDir: dirB}
	magicDir := filepath.Join(workDir, "out-magic")
	magic := mineruAttempt{args: mk("-p", input, "-o", magicDir, "-m", "auto", "-l", "ch"), outDir: magicDir}

	switch target.Kind {
	case "kit":
		return []mineruAttempt{kit, legacyA, doclib, magic}
	case "magic":
		return []mineruAttempt{magic, kit, legacyA, doclib}
	default: // old "mineru" CLI (2.x/3.x) or unknown wrapper
		return []mineruAttempt{legacyA, legacyB, kit, doclib, magic}
	}
}

func (a *app) setMineruJobPhase(job *mineruJob, phase string) {
	job.mu.Lock()
	job.Phase = phase
	job.mu.Unlock()
}

func (a *app) appendMineruLog(job *mineruJob, line string) {
	line = strings.TrimRight(line, "\r\n")
	line = strings.ToValidUTF8(line, "")
	if strings.TrimSpace(line) == "" {
		return
	}
	if len([]rune(line)) > 500 {
		line = string([]rune(line)[:500])
	}
	phase := mineruPhaseFromLog(line)
	job.mu.Lock()
	defer job.mu.Unlock()
	job.Log += line + "\n"
	if len(job.Log) > 16000 {
		job.Log = job.Log[len(job.Log)-12000:]
	}
	if phase != "" {
		job.Phase = phase
	}
}

func mineruPhaseFromLog(line string) string {
	l := strings.ToLower(line)
	switch {
	case strings.Contains(l, "download") || strings.Contains(line, "下载"):
		return "首次运行：正在下载模型（约 2–3 GB，只需一次）…"
	case strings.Contains(l, "layout") || strings.Contains(line, "版面"):
		return "版面分析中…"
	case strings.Contains(l, "formula") || strings.Contains(line, "公式"):
		return "公式识别中…"
	case strings.Contains(l, "table") || strings.Contains(line, "表格"):
		return "表格识别中…"
	case strings.Contains(l, "ocr"):
		return "OCR 文字识别中…"
	}
	return ""
}

func (a *app) finishMineruJob(job *mineruJob, markdown, errMsg string) {
	job.mu.Lock()
	defer job.mu.Unlock()
	job.Finished = time.Now()
	if errMsg != "" {
		job.Status = "error"
		job.Error = errMsg
		job.Phase = "解析失败"
		return
	}
	job.Status = "done"
	job.Markdown = markdown
	job.Phase = "转换完成"
}

func (a *app) runMineruJob(job *mineruJob, cfg mineruConfig, target mineruTarget, pdfPath string) {
	workDir, err := os.MkdirTemp("", "mn-mineru-")
	if err != nil {
		a.finishMineruJob(job, "", "无法创建临时目录："+err.Error())
		return
	}
	defer os.RemoveAll(workDir)
	input := filepath.Join(workDir, "input.pdf")
	if err := copyFileForMineru(pdfPath, input); err != nil {
		a.finishMineruJob(job, "", "复制 PDF 到临时目录失败："+err.Error())
		return
	}
	timeout := time.Duration(cfg.TimeoutMin) * time.Minute
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()

	attempts := mineruAttempts(target, input, workDir, cfg.Tier)
	lastErr := ""
	for idx, att := range attempts {
		if ctx.Err() != nil {
			lastErr = "解析超时（超过 " + strconv.Itoa(cfg.TimeoutMin) + " 分钟）"
			break
		}
		if idx > 0 {
			a.setMineruJobPhase(job, "尝试兼容模式解析（"+strconv.Itoa(idx+1)+"/"+strconv.Itoa(len(attempts))+"）…")
		}
		md, runErr := a.runMineruAttempt(ctx, job, target, att, workDir)
		if runErr == nil && strings.TrimSpace(md) != "" {
			md = normalizeMineruMarkdown(md)
			a.finishMineruJob(job, md, "")
			a.logf("mineru job %s done: %d chars (attempt %d)", job.ID, len([]rune(md)), idx+1)
			return
		}
		if runErr != nil {
			lastErr = runErr.Error()
		} else {
			lastErr = "命令执行完成但没有生成 Markdown"
		}
		if ctx.Err() == context.DeadlineExceeded {
			lastErr = "解析超时（超过 " + strconv.Itoa(cfg.TimeoutMin) + " 分钟）"
			break
		}
	}
	if lastErr == "" {
		lastErr = "MinerU 解析失败"
	}
	a.finishMineruJob(job, "", lastErr)
	a.logf("mineru job %s failed: %s", job.ID, lastErr)
}

func (a *app) runMineruAttempt(ctx context.Context, job *mineruJob, target mineruTarget, att mineruAttempt, workDir string) (string, error) {
	if len(att.args) > 0 {
		for _, arg := range att.args {
			if strings.HasPrefix(arg, workDir) {
				_ = os.MkdirAll(filepath.Dir(arg), 0o755)
			}
		}
	}
	cmd := exec.CommandContext(ctx, target.Exe, att.args...)
	cmd.Dir = workDir
	cmd.Env = mineruEnv(target.RuntimeDir)
	hideCommandWindow(cmd)
	pr, pw, err := os.Pipe()
	if err != nil {
		return "", err
	}
	cmd.Stdout = pw
	cmd.Stderr = pw
	if devNull, e := os.Open(os.DevNull); e == nil {
		cmd.Stdin = devNull
		defer devNull.Close()
	}
	if err := cmd.Start(); err != nil {
		pw.Close()
		pr.Close()
		return "", err
	}
	pw.Close()
	drained := make(chan struct{})
	go func() {
		defer close(drained)
		defer pr.Close()
		sc := bufio.NewScanner(pr)
		sc.Buffer(make([]byte, 0, 64*1024), 1024*1024)
		for sc.Scan() {
			a.appendMineruLog(job, sc.Text())
		}
	}()
	waitErr := cmd.Wait()
	<-drained
	if ctx.Err() == context.DeadlineExceeded {
		return "", errors.New("解析超时")
	}
	if waitErr != nil {
		tail := ""
		job.mu.Lock()
		tail = job.Log
		job.mu.Unlock()
		if t := lastNonEmptyLogLines(tail, 2, 300); t != "" {
			return "", fmt.Errorf("命令退出失败（%v）：%s", waitErr, t)
		}
		return "", fmt.Errorf("命令退出失败（%v）", waitErr)
	}
	if att.outFile != "" {
		if b, e := os.ReadFile(att.outFile); e == nil && len(bytes.TrimSpace(b)) > 0 {
			return string(b), nil
		}
	}
	searchRoot := att.outDir
	if searchRoot == "" {
		searchRoot = workDir
	}
	if p := findMineruMarkdown(searchRoot); p != "" {
		if b, e := os.ReadFile(p); e == nil && len(bytes.TrimSpace(b)) > 0 {
			return string(b), nil
		}
	}
	return "", errors.New("命令执行完成但没有生成 Markdown 文件")
}

func lastNonEmptyLogLines(log string, maxLines, maxLen int) string {
	lines := strings.Split(strings.TrimSpace(log), "\n")
	out := make([]string, 0, maxLines)
	for i := len(lines) - 1; i >= 0 && len(out) < maxLines; i-- {
		ln := strings.TrimSpace(lines[i])
		if ln == "" {
			continue
		}
		dup := false
		for _, prev := range out {
			if prev == ln {
				dup = true
				break
			}
		}
		if dup {
			continue
		}
		rs := []rune(ln)
		if len(rs) > maxLen {
			ln = string(rs[:maxLen]) + "…"
		}
		out = append([]string{ln}, out...)
	}
	return strings.Join(out, " | ")
}

func findMineruMarkdown(root string) string {
	best := ""
	var bestSize int64
	_ = filepath.WalkDir(root, func(p string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		if strings.EqualFold(filepath.Ext(p), ".md") {
			if fi, e := d.Info(); e == nil && fi.Size() > bestSize {
				best, bestSize = p, fi.Size()
			}
		}
		return nil
	})
	return best
}

func copyFileForMineru(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	_, copyErr := io.Copy(out, in)
	closeErr := out.Close()
	if copyErr != nil {
		return copyErr
	}
	return closeErr
}

var (
	mineruMdImageRe = regexp.MustCompile(`!\[[^\]]*\]\(<?(?:\./|\.\./|images/|assets/|media/|file:)[^)\n]*\)`)
	mineruHtmlImgRe = regexp.MustCompile(`<img\b[^>]*src=["'](?:\./|\.\./|images/|assets/|media/|file:)[^"']*["'][^>]*>`)
	mineruBlankRe   = regexp.MustCompile(`\n{3,}`)
)

// normalizeMineruMarkdown 清理 MinerU 输出：去掉指向本地临时目录的图片引用（单文件保存后无法访问）。
func normalizeMineruMarkdown(md string) string {
	md = strings.ReplaceAll(md, "\r\n", "\n")
	md = mineruMdImageRe.ReplaceAllString(md, "")
	md = mineruHtmlImgRe.ReplaceAllString(md, "")
	md = mineruBlankRe.ReplaceAllString(md, "\n\n")
	md = strings.TrimSpace(md)
	if md != "" {
		md += "\n"
	}
	return md
}

func isWindows() bool {
	return runtime.GOOS == "windows"
}
