//go:build !windows && !darwin

package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
)

// portableBaseDir：非 Windows / macOS（开发 / 测试用）与可执行文件同目录
func portableBaseDir() string {
	return exeDir()
}

// cleanupBrowser：其他平台启动的浏览器由用户自行管理，无需清理
func cleanupBrowser() {}

// defaultDataDir：非 Windows（开发 / 测试用）~/.local/share/MarginNote
func defaultDataDir() string {
	if d := os.Getenv("XDG_DATA_HOME"); d != "" {
		return filepath.Join(d, "MarginNote")
	}
	if h, err := os.UserHomeDir(); err == nil {
		return filepath.Join(h, ".local", "share", "MarginNote")
	}
	return filepath.Join(os.TempDir(), "MarginNote")
}

func findBrowser() string {
	candidates := []string{}
	if p := os.Getenv("MN_BROWSER"); p != "" {
		candidates = append(candidates, p)
	}
	for _, n := range []string{"chromium", "chromium-browser", "google-chrome", "chrome", "microsoft-edge"} {
		if p, err := exec.LookPath(n); err == nil {
			candidates = append(candidates, p)
		}
	}
	for _, c := range candidates {
		if fileExists(c) {
			return c
		}
	}
	return ""
}

// openAppWindow 在 Linux / macOS 上仅用于开发调试：有 Chromium 系浏览器时用 --app 窗口。
func openAppWindow(url, profileDir string, wait bool) (<-chan struct{}, error) {
	exe := findBrowser()
	if exe == "" {
		return nil, nil
	}
	args := []string{
		"--app=" + url,
		"--user-data-dir=" + profileDir,
		"--no-first-run",
		"--no-default-browser-check",
		"--window-size=1440,940",
	}
	cmd := exec.Command(exe, args...)
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	if !wait {
		go func() { _ = cmd.Wait() }()
		return nil, nil
	}
	done := make(chan struct{})
	go func() {
		_ = cmd.Wait()
		close(done)
	}()
	return done, nil
}

func fatal(msg string) {
	fmt.Fprintln(os.Stderr, msg)
	os.Exit(1)
}
