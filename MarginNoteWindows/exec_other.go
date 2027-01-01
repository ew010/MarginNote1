//go:build !windows

package main

import "os/exec"

// hideCommandWindow 在非 Windows 平台上无需处理窗口隐藏。
func hideCommandWindow(cmd *exec.Cmd) {}
