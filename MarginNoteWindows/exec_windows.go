//go:build windows

package main

import (
	"os/exec"
	"syscall"
)

// hideCommandWindow 让后台调用的外部命令（MinerU / Python）不弹出黑色控制台窗口。
func hideCommandWindow(cmd *exec.Cmd) {
	const createNoWindow = 0x08000000
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: createNoWindow,
	}
}
