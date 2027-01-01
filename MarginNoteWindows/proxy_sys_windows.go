//go:build windows

package main

import (
	"strings"
	"syscall"
	"unicode/utf16"
	"unsafe"
)

var (
	advapi32                           = syscall.NewLazyDLL("advapi32.dll")
	procRegOpenKeyExW                  = advapi32.NewProc("RegOpenKeyExW")
	procRegQueryValueExW               = advapi32.NewProc("RegQueryValueExW")
	procRegCloseKey                    = advapi32.NewProc("RegCloseKey")
	winhttp                            = syscall.NewLazyDLL("winhttp.dll")
	procWinHttpOpen                    = winhttp.NewProc("WinHttpOpen")
	procWinHttpGetProxyForUrl          = winhttp.NewProc("WinHttpGetProxyForUrl")
	procWinHttpCloseHandle             = winhttp.NewProc("WinHttpCloseHandle")
	procWinHttpFreeProxyInfo           = winhttp.NewProc("WinHttpFreeProxyInfo")
	procWinHttpGetIEProxyConfigForUser = winhttp.NewProc("WinHttpGetIEProxyConfigForCurrentUser")
	kernel32                           = syscall.NewLazyDLL("kernel32.dll")
	procGlobalFree                     = kernel32.NewProc("GlobalFree")
)

type ieProxyConfig struct {
	fAutoDetect       uint32
	_                 uint32
	lpszAutoConfigUrl *uint16
	lpszProxy         *uint16
	lpszProxyBypass   *uint16
	dwReserved        uint32
	_                 uint32
}

type winhttpAutoProxyOptions struct {
	dwFlags                uint32
	dwAutoDetectFlags      uint32
	fAutoLogonIfChallenged uint32
	_                      uint32
	lpszAutoConfigUrl      *uint16
	lpszProxy              *uint16
	lpszProxyBypass        *uint16
	dwReserved             uint32
	_                      uint32
}

type winhttpProxyInfo struct {
	dwAccessType    uint32
	_               uint32
	lpszProxy       *uint16
	lpszProxyBypass *uint16
}

const (
	winhttpAccessTypeDefaultProxy = 0
	winhttpAccessTypeNamedProxy   = 3
	winhttpAutoProxyConfigURL     = 0x00000002
	winhttpAutoProxyAutoDetect    = 0x00000001
	winhttpAutoDetectDHCP         = 0x00000001
	winhttpAutoDetectDNSA         = 0x00000002
)

// systemProxy 读取 Windows 系统代理：优先用 WinHTTP 解析 PAC / 自动代理，再回退读注册表。
func systemProxy() string {
	if p := winhttpSystemProxy(); p != "" {
		return p
	}
	return registrySystemProxy()
}

// winhttpSystemProxy 使用浏览器同款 WinINET/WinHTTP 代理配置（含 PAC 脚本与 WPAD 自动检测）。
func winhttpSystemProxy() string {
	var cfg ieProxyConfig
	r, _, _ := procWinHttpGetIEProxyConfigForUser.Call(uintptr(unsafe.Pointer(&cfg)))
	if r == 0 {
		return ""
	}
	defer func() {
		if cfg.lpszAutoConfigUrl != nil {
			procGlobalFree.Call(uintptr(unsafe.Pointer(cfg.lpszAutoConfigUrl)))
		}
		if cfg.lpszProxy != nil {
			procGlobalFree.Call(uintptr(unsafe.Pointer(cfg.lpszProxy)))
		}
		if cfg.lpszProxyBypass != nil {
			procGlobalFree.Call(uintptr(unsafe.Pointer(cfg.lpszProxyBypass)))
		}
	}()

	target, _ := syscall.UTF16PtrFromString("https://lens.google.com/v3/upload")
	opts := winhttpAutoProxyOptions{
		fAutoLogonIfChallenged: 1,
	}
	if cfg.lpszAutoConfigUrl != nil && *cfg.lpszAutoConfigUrl != 0 {
		opts.dwFlags = winhttpAutoProxyConfigURL
		opts.lpszAutoConfigUrl = cfg.lpszAutoConfigUrl
	} else if cfg.fAutoDetect != 0 {
		opts.dwFlags = winhttpAutoProxyAutoDetect
		opts.dwAutoDetectFlags = winhttpAutoDetectDHCP | winhttpAutoDetectDNSA
	} else {
		// 静态代理直接走注册表逻辑即可
		return ""
	}
	session, _, _ := procWinHttpOpen.Call(0, winhttpAccessTypeDefaultProxy, 0, 0, 0)
	if session == 0 {
		return ""
	}
	defer procWinHttpCloseHandle.Call(session)

	var info winhttpProxyInfo
	r, _, _ = procWinHttpGetProxyForUrl.Call(session, uintptr(unsafe.Pointer(target)),
		uintptr(unsafe.Pointer(&opts)), uintptr(unsafe.Pointer(&info)))
	if r == 0 {
		return ""
	}
	defer procWinHttpFreeProxyInfo.Call(uintptr(unsafe.Pointer(&info)))
	if info.dwAccessType != winhttpAccessTypeNamedProxy || info.lpszProxy == nil {
		return ""
	}
	raw := readUTF16Ptr(info.lpszProxy, 2048)
	// 可能返回 "http=host:port;https=host:port" 或空格分隔的多个代理
	for _, part := range strings.FieldsFunc(raw, func(c rune) bool { return c == ' ' || c == ';' }) {
		if p := normalizeSystemProxyValue(strings.TrimSpace(part)); p != "" {
			if _, err := parseProxyURL(p); err == nil {
				return p
			}
		}
	}
	return normalizeSystemProxyValue(raw)
}

func readUTF16Ptr(p *uint16, maxChars int) string {
	if p == nil {
		return ""
	}
	out := make([]uint16, 0, 128)
	for i := 0; i < maxChars; i++ {
		v := *(*uint16)(unsafe.Add(unsafe.Pointer(p), uintptr(i)*2))
		if v == 0 {
			break
		}
		out = append(out, v)
	}
	return string(utf16.Decode(out))
}

// registrySystemProxy 读取 HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings。
func registrySystemProxy() string {
	const hkeyCurrentUser = uintptr(0x80000001)
	const keyQueryValue = uintptr(0x0001)
	var h syscall.Handle
	subkey, err := syscall.UTF16PtrFromString(`Software\Microsoft\Windows\CurrentVersion\Internet Settings`)
	if err != nil {
		return ""
	}
	r, _, _ := procRegOpenKeyExW.Call(hkeyCurrentUser, uintptr(unsafe.Pointer(subkey)), 0, keyQueryValue, uintptr(unsafe.Pointer(&h)))
	if r != 0 {
		return ""
	}
	defer procRegCloseKey.Call(uintptr(h))

	enableName, _ := syscall.UTF16PtrFromString("ProxyEnable")
	var typ, enabled uint32
	size := uint32(4)
	r, _, _ = procRegQueryValueExW.Call(uintptr(h), uintptr(unsafe.Pointer(enableName)), 0,
		uintptr(unsafe.Pointer(&typ)), uintptr(unsafe.Pointer(&enabled)), uintptr(unsafe.Pointer(&size)))
	if r != 0 || typ != 4 || enabled == 0 {
		return ""
	}
	serverName, _ := syscall.UTF16PtrFromString("ProxyServer")
	buf := make([]uint16, 1024)
	size = uint32(len(buf) * 2)
	r, _, _ = procRegQueryValueExW.Call(uintptr(h), uintptr(unsafe.Pointer(serverName)), 0,
		uintptr(unsafe.Pointer(&typ)), uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&size)))
	if r != 0 || (typ != 1 && typ != 2) {
		return ""
	}
	raw := strings.TrimSpace(syscall.UTF16ToString(buf))
	return normalizeSystemProxyValue(raw)
}
