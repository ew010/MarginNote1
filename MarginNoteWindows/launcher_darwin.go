//go:build darwin

package main

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
)

// defaultDataDir：~/Library/Application Support/MarginNote
func defaultDataDir() string {
	if h, err := os.UserHomeDir(); err == nil && h != "" {
		return filepath.Join(h, "Library", "Application Support", "MarginNote")
	}
	return filepath.Join(os.TempDir(), "MarginNote")
}

// portableBaseDir：便携模式的数据目录基准。
// 运行在 .app 包内时返回 .app 所在的目录（方便把 portable.txt 与 MarginNote.app 放在一起），
// 否则返回可执行文件所在目录。
func portableBaseDir() string {
	dir := exeDir()
	// .../MarginNote.app/Contents/MacOS
	if strings.EqualFold(filepath.Base(dir), "MacOS") {
		contents := filepath.Dir(dir)
		if strings.EqualFold(filepath.Base(contents), "Contents") {
			return filepath.Dir(filepath.Dir(contents))
		}
	}
	return dir
}

func browserCandidates() []string {
	var out []string
	if p := os.Getenv("MN_BROWSER"); p != "" {
		out = append(out, p)
	}
	rels := []string{
		"Google Chrome.app/Contents/MacOS/Google Chrome",
		"Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
		"Chromium.app/Contents/MacOS/Chromium",
		"Brave Browser.app/Contents/MacOS/Brave Browser",
	}
	if h, err := os.UserHomeDir(); err == nil && h != "" {
		for _, rel := range rels {
			out = append(out, filepath.Join(h, "Applications", rel))
		}
	}
	for _, rel := range rels {
		out = append(out, filepath.Join("/Applications", rel))
	}
	return out
}

func findBrowser() string {
	for _, c := range browserCandidates() {
		if fileExists(c) {
			return c
		}
	}
	return ""
}

var (
	launchedMu sync.Mutex
	launchCmd  *exec.Cmd
)

// openAppWindow 用 Chrome / Edge 等的 --app 模式打开独立窗口，并使用独立的 user-data-dir：
// 既是单独进程（不干扰用户自己的浏览器配置），也能在窗口关闭后由 cleanupBrowser 结束它。
// 找不到 Chromium 系浏览器时退回系统默认浏览器（返回 nil 通道，表示无法感知窗口关闭）。
func openAppWindow(url, profileDir string, wait bool) (<-chan struct{}, error) {
	exe := findBrowser()
	if exe == "" {
		if err := exec.Command("open", url).Run(); err != nil {
			return nil, err
		}
		return nil, nil
	}
	args := []string{
		"--app=" + url,
		"--user-data-dir=" + profileDir,
		"--no-first-run",
		"--no-default-browser-check",
		"--disable-sync",
		"--disable-background-mode",
		"--disable-extensions",
		"--disable-features=Translate",
		"--window-size=1440,940",
		"--lang=zh-CN",
	}
	cmd := exec.Command(exe, args...)
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	done := make(chan struct{})
	go func() {
		_ = cmd.Wait()
		close(done)
	}()
	if wait {
		launchedMu.Lock()
		launchCmd = cmd
		launchedMu.Unlock()
		return done, nil
	}
	return nil, nil
}

// cleanupBrowser 在本进程退出前结束由本次启动的浏览器实例（macOS 上关闭最后的窗口后应用常驻 Dock）。
func cleanupBrowser() {
	launchedMu.Lock()
	cmd := launchCmd
	launchCmd = nil
	launchedMu.Unlock()
	if cmd == nil || cmd.Process == nil {
		return
	}
	if err := cmd.Process.Signal(syscall.SIGTERM); err == nil {
		time.Sleep(300 * time.Millisecond)
	}
	_ = cmd.Process.Kill()
}

// quoteAppleScript 把任意文本转成 AppleScript 字符串字面量。
func quoteAppleScript(s string) string {
	r := strings.NewReplacer(
		"\\", "\\\\",
		"\"", "\\\"",
		"\n", "\\n",
		"\r", "",
	)
	return "\"" + r.Replace(s) + "\""
}

// fatal 从 Finder 双击启动时没有终端，用系统对话框把错误显示出来（最多等 20 秒，避免卡住退出）。
func fatal(msg string) {
	script := "display alert " + quoteAppleScript(appName) + " message " + quoteAppleScript(msg) +
		" as critical buttons {\"好\"} default button 1"
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	_ = exec.CommandContext(ctx, "osascript", "-e", script).Run()
	_, _ = os.Stderr.WriteString(msg + "\n")
	os.Exit(1)
}
