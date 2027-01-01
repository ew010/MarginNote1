//go:build !windows && !darwin

package main

import "errors"

// pickPDFPaths 在非 Windows 平台（本地调试/测试用构建）不可用。
func pickPDFPaths() ([]string, error) {
	return nil, errors.New("当前平台不支持系统文件选择框")
}
