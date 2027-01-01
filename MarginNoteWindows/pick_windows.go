//go:build windows

package main

import (
	"fmt"
	"path/filepath"
	"runtime"
	"syscall"
	"unsafe"
)

var (
	comdlg32             = syscall.NewLazyDLL("comdlg32.dll")
	procGetOpenFileNameW = comdlg32.NewProc("GetOpenFileNameW")
	procCommDlgExtErr    = comdlg32.NewProc("CommDlgExtendedError")
	ole32                = syscall.NewLazyDLL("ole32.dll")
	procCoInitializeEx   = ole32.NewProc("CoInitializeEx")
	procCoUninitialize   = ole32.NewProc("CoUninitialize")
)

// OPENFILENAMEW（64 位布局，共 152 字节）
type openFileNameW struct {
	structSize        uint32
	hwndOwner         uintptr
	hInstance         uintptr
	lpstrFilter       *uint16
	lpstrCustomFilter *uint16
	nMaxCustFilter    uint32
	nFilterIndex      uint32
	lpstrFile         *uint16
	nMaxFile          uint32
	lpstrFileTitle    *uint16
	nMaxFileTitle     uint32
	lpstrInitialDir   *uint16
	lpstrTitle        *uint16
	flags             uint32
	nFileOffset       uint16
	nFileExtension    uint16
	lpstrDefExt       *uint16
	lCustData         uintptr
	lpfnHook          uintptr
	lpTemplateName    *uint16
	pvReserved        unsafe.Pointer
	dwReserved        uint32
	flagsEx           uint32
}

const (
	ofnAllowMultiSelect = 0x00000200
	ofnNoChangeDir      = 0x00000008
	ofnHideReadOnly     = 0x00000004
	ofnPathMustExist    = 0x00000800
	ofnFileMustExist    = 0x00001000
	ofnExplorer         = 0x00080000
)

// pickPDFPaths 弹出系统文件选择框（可多选 PDF），返回所选文件的完整路径；用户取消返回空切片。
// 任何底层异常都转成 error 返回，避免 panic 让 HTTP 服务返回不可读的 500 文本。
func pickPDFPaths() (out []string, err error) {
	defer func() {
		if rec := recover(); rec != nil {
			err = fmt.Errorf("系统文件选择框异常：%v", rec)
		}
	}()

	// 显式检查 DLL 与入口是否存在，避免 LazyProc.mustFind 直接 panic
	if e := comdlg32.Load(); e != nil {
		return nil, fmt.Errorf("无法加载 comdlg32.dll：%w", e)
	}
	if e := procGetOpenFileNameW.Find(); e != nil {
		return nil, fmt.Errorf("无法加载 GetOpenFileNameW：%w", e)
	}
	_ = procCommDlgExtErr.Find()

	// 系统对话框需要在稳定的 OS 线程上运行，且 Vista+ 的通用对话框依赖 COM STA
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if e := ole32.Load(); e == nil {
		if e := procCoInitializeEx.Find(); e == nil {
			hr, _, _ := procCoInitializeEx.Call(0, 2) // COINIT_APARTMENTTHREADED
			if hr == 0 || hr == 0x08000001 {          // S_OK / S_FALSE（已初始化）
				defer procCoUninitialize.Call()
			}
		}
	}

	// 32768 个 UTF-16 字符：多选时"目录\0文件1\0文件2\0\0"，足以容纳大量文件
	buf := make([]uint16, 32768)
	filter := utf16NulTerminated(
		"PDF 文件 (*.pdf)", "*.pdf",
		"所有文件 (*.*)", "*.*",
	)
	title := syscall.StringToUTF16Ptr("选择 PDF 文件（只登记原文件路径，不复制）")

	// hwndOwner 传 0：不把浏览器（另一进程）的窗口句柄当作模态 owner，
	// 避免跨线程/跨进程模态导致的阻塞与对话框异常。
	ofn := openFileNameW{
		lpstrFilter:  &filter[0],
		nFilterIndex: 1,
		lpstrFile:    &buf[0],
		nMaxFile:     uint32(len(buf)),
		lpstrTitle:   title,
		flags: ofnExplorer | ofnFileMustExist | ofnPathMustExist |
			ofnAllowMultiSelect | ofnHideReadOnly,
	}
	ofn.structSize = uint32(unsafe.Sizeof(ofn))

	r, _, callErr := procGetOpenFileNameW.Call(uintptr(unsafe.Pointer(&ofn)))
	runtime.KeepAlive(ofn)
	runtime.KeepAlive(buf)
	runtime.KeepAlive(filter)
	runtime.KeepAlive(title)
	if r == 0 {
		// CommDlgExtendedError 返回 0 表示用户主动取消；非 0 则是真实错误
		extErr, _, _ := procCommDlgExtErr.Call()
		if extErr == 0 {
			return nil, nil
		}
		return nil, fmt.Errorf("文件选择框错误（代码 0x%X，系统错误 %v）", extErr, callErr)
	}

	// 解析双 NUL 分隔的结果：单选时 buf 直接是完整路径；多选时首段是目录，后续是文件名
	var parts []string
	for i := 0; i < len(buf); {
		j := i
		for j < len(buf) && buf[j] != 0 {
			j++
		}
		if j == i {
			break
		}
		parts = append(parts, syscall.UTF16ToString(buf[i:j]))
		i = j + 1
	}
	if len(parts) == 0 {
		return nil, nil
	}
	if len(parts) == 1 {
		return parts, nil
	}
	dir := parts[0]
	out = make([]string, 0, len(parts)-1)
	for _, name := range parts[1:] {
		out = append(out, filepath.Join(dir, name))
	}
	return out, nil
}
