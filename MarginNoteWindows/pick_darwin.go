//go:build darwin

package main

import (
	"bytes"
	"errors"
	"os/exec"
	"strings"
)

// 用系统自带的 osascript 弹出原生文件选择框（可多选）。返回 POSIX 路径，一行一个；
// 用户取消返回空输出。不限制文件类型，后续 registerPath 会校验是否为 PDF。
const pickPDFScript = `set res to ""
try
	set picked to choose file with prompt "选择 PDF 文件（只登记原文件路径，不复制）" with multiple selections allowed
	repeat with f in picked
		set res to res & (POSIX path of f) & linefeed
	end repeat
on error msg number errNum
	if errNum is -128 then
		return ""
	end if
	error msg number errNum
end try
return res`

// pickPDFPaths 弹出系统文件选择框（可多选 PDF），返回所选文件的完整路径；用户取消返回空切片。
func pickPDFPaths() ([]string, error) {
	cmd := exec.Command("osascript", "-e", pickPDFScript)
	var out, errBuf bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &errBuf
	if err := cmd.Run(); err != nil {
		detail := strings.TrimSpace(errBuf.String())
		if detail == "" {
			detail = err.Error()
		}
		return nil, errors.New("无法弹出系统文件选择框：" + detail)
	}
	paths := make([]string, 0, 4)
	for _, line := range strings.Split(out.String(), "\n") {
		line = strings.TrimRight(line, "\r")
		if line == "" {
			continue
		}
		paths = append(paths, line)
	}
	return paths, nil
}
