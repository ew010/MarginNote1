//go:build windows

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"unsafe"
)

// portableBaseDir：Windows 便携模式与 exe 同目录
func portableBaseDir() string {
	return exeDir()
}

// cleanupBrowser：Windows 上用独立 user-data-dir 的浏览器进程随窗口关闭自行退出，无需额外清理
func cleanupBrowser() {}

// defaultDataDir：%LOCALAPPDATA%\MarginNote
func defaultDataDir() string {
	if d := os.Getenv("LOCALAPPDATA"); d != "" {
		return filepath.Join(d, "MarginNote")
	}
	if h, err := os.UserHomeDir(); err == nil {
		return filepath.Join(h, "MarginNote")
	}
	return filepath.Join(os.TempDir(), "MarginNote")
}

func browserCandidates() []string {
	var out []string
	if p := os.Getenv("MN_BROWSER"); p != "" {
		out = append(out, p)
	}
	for _, env := range []string{"ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"} {
		base := os.Getenv(env)
		if base == "" {
			continue
		}
		out = append(out,
			filepath.Join(base, "Microsoft", "Edge", "Application", "msedge.exe"),
			filepath.Join(base, "Google", "Chrome", "Application", "chrome.exe"),
		)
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

// openAppWindow 用 Edge / Chrome 的 --app 模式打开独立窗口（无地址栏、无标签页），
// 独立的 user-data-dir 保证是一个独立进程，且不干扰用户自己的浏览器配置。
// 找不到浏览器时退回系统默认浏览器（返回 nil 通道，表示无法感知窗口关闭）。
func openAppWindow(url, profileDir string, wait bool) (<-chan struct{}, error) {
	exe := findBrowser()
	if exe == "" {
		cmd := exec.Command("rundll32", "url.dll,FileProtocolHandler", url)
		cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
		if err := cmd.Start(); err != nil {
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
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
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

var (
	user32         = syscall.NewLazyDLL("user32.dll")
	procMessageBox = user32.NewProc("MessageBoxW")
)

// fatal 弹一个错误框（windowsgui 版本没有控制台）并退出。
func fatal(msg string) {
	text, _ := syscall.UTF16PtrFromString(msg)
	title, _ := syscall.UTF16PtrFromString(appName)
	procMessageBox.Call(0, uintptr(unsafe.Pointer(text)), uintptr(unsafe.Pointer(title)), 0x10) // MB_ICONERROR
	os.Exit(1)
}
