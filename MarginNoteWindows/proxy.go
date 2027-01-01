package main

import (
	"bufio"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// 代理设置持久化在 <dataDir>/proxy.txt：留空表示自动识别系统代理 / 本机常见代理端口。
func proxyConfigPath(dataDir string) string {
	return filepath.Join(dataDir, "proxy.txt")
}

func readExplicitProxy(dataDir string) string {
	raw, err := os.ReadFile(proxyConfigPath(dataDir))
	if err != nil {
		return ""
	}
	p := strings.TrimSpace(string(raw))
	if _, err := parseProxyURL(p); err != nil {
		return ""
	}
	return p
}

func writeExplicitProxy(dataDir, p string) error {
	p = strings.TrimSpace(p)
	cfg := proxyConfigPath(dataDir)
	if p == "" {
		if err := os.Remove(cfg); err != nil && !os.IsNotExist(err) {
			return err
		}
		return nil
	}
	if _, err := parseProxyURL(p); err != nil {
		return err
	}
	return os.WriteFile(cfg, []byte(p+"\n"), 0o600)
}

func parseProxyURL(raw string) (*url.URL, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, errors.New("代理地址为空")
	}
	if !strings.Contains(raw, "://") {
		raw = "http://" + raw
	}
	u, err := url.Parse(raw)
	if err != nil {
		return nil, errors.New("代理地址格式无效")
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" && scheme != "socks5" && scheme != "socks5h" {
		return nil, errors.New("仅支持 http / https / socks5 代理")
	}
	if u.Hostname() == "" || u.Port() == "" {
		return nil, errors.New("代理地址需包含主机名和端口，例如 http://127.0.0.1:7890")
	}
	if _, err := strconv.Atoi(u.Port()); err != nil {
		return nil, errors.New("代理端口无效")
	}
	return u, nil
}

// proxyState 描述当前代理来源，用于前端展示与排障。
type proxyState struct {
	Proxy  string `json:"proxy"`
	Auto   string `json:"auto"`
	Source string `json:"source"`
}

func (a *app) currentProxy() proxyState {
	explicit := readExplicitProxy(a.dataDir)
	auto := detectAutoProxy()
	if explicit != "" {
		return proxyState{Proxy: explicit, Auto: auto, Source: "手动设置"}
	}
	if auto != "" {
		return proxyState{Auto: auto, Source: "自动检测"}
	}
	return proxyState{Source: "直连"}
}

func (a *app) translateProxyURL() string {
	st := a.currentProxy()
	if st.Proxy != "" {
		return st.Proxy
	}
	return st.Auto
}

// apiProxy 查询或保存截图翻译使用的代理。
func (a *app) apiProxy(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		writeJSON(w, http.StatusOK, map[string]interface{}{"ok": true, "state": a.currentProxy()})
	case http.MethodPost, http.MethodPut, http.MethodDelete:
		var req struct {
			Proxy *string `json:"proxy"`
		}
		if r.Method == http.MethodDelete {
			empty := ""
			req.Proxy = &empty
		} else if err := json.NewDecoder(io.LimitReader(r.Body, 8<<10)).Decode(&req); err != nil || req.Proxy == nil {
			writeJSON(w, http.StatusBadRequest, map[string]interface{}{"ok": false, "error": "请求格式无效"})
			return
		}
		if err := writeExplicitProxy(a.dataDir, *req.Proxy); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]interface{}{"ok": false, "error": err.Error()})
			return
		}
		a.logf("translate proxy set to %q", strings.TrimSpace(*req.Proxy))
		writeJSON(w, http.StatusOK, map[string]interface{}{"ok": true, "state": a.currentProxy()})
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

// apiProxyTest 诊断当前代理下 Google 与 Lens 的可达性，便于定位 VPN / PAC 分流问题。
func (a *app) apiProxyTest(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost && r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	st := a.currentProxy()
	p := st.Proxy
	if p == "" {
		p = st.Auto
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"ok": true, "state": st, "diag": diagnoseTranslateProxy(p),
	})
}

type proxyProbe struct {
	OK      bool   `json:"ok"`
	Status  int    `json:"status,omitempty"`
	MS      int64  `json:"ms"`
	Error   string `json:"error,omitempty"`
	Address string `json:"address,omitempty"`
}

func probeURL(client *http.Client, rawURL string) proxyProbe {
	start := time.Now()
	req, err := http.NewRequest(http.MethodHead, rawURL, nil)
	if err != nil {
		return proxyProbe{MS: time.Since(start).Milliseconds(), Error: err.Error()}
	}
	req.Header.Set("User-Agent", "Mozilla/5.0")
	resp, err := client.Do(req)
	ms := time.Since(start).Milliseconds()
	if err != nil {
		return proxyProbe{MS: ms, Error: err.Error()}
	}
	_ = resp.Body.Close()
	return proxyProbe{OK: true, Status: resp.StatusCode, MS: ms, Address: resp.Request.URL.Host}
}

var (
	diagGoogleURL = "https://www.google.com/"
	diagTextURL   = "https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=zh-CN&dt=t&q=Hello"
	diagLensURL   = "https://lens.google.com/v3/upload"
	diagLensHost  = "lens.google.com"
)

func diagnoseTranslateProxy(proxyURL string) map[string]interface{} {
	client, err := translateHTTPClient(proxyURL, true)
	if err != nil {
		return map[string]interface{}{"ok": false, "error": err.Error()}
	}
	client.Timeout = 7 * time.Second
	ips, dnsErr := net.LookupHost(diagLensHost)
	dns := proxyProbe{OK: dnsErr == nil, MS: 0}
	if dnsErr != nil {
		dns.Error = dnsErr.Error()
	} else if len(ips) > 0 {
		dns.Address = strings.Join(ips, ", ")
	}
	google := probeURL(client, diagGoogleURL)
	textAPI := probeURL(client, diagTextURL)
	lens := probeURL(client, diagLensURL)
	hint := ""
	switch {
	case lens.OK:
		hint = "lens.google.com 可连通，可以直接使用截图翻译"
	case textAPI.OK:
		hint = "lens.google.com 不通，但 translate.googleapis.com 可连通：截图直传不可用，点「备用：本地 OCR + 谷歌文本翻译」仍可完成翻译"
	case google.OK:
		hint = "google.com 可通但 translate.googleapis.com / lens.google.com 不通：VPN 分流规则可能漏了 Google 翻译域名，请让 *.googleapis.com 与 lens.google.com 走代理，或改用支持全局代理的模式"
	case !dns.OK:
		hint = "DNS 无法解析 lens.google.com，请检查网络或代理的 DNS 设置"
	default:
		hint = "Google 均无法连接：代理未生效或代理无法访问 Google，请检查代理设置（也可把代理地址填入上方输入框）"
	}
	return map[string]interface{}{
		"ok": true, "proxy": proxyURL, "dns": dns, "google": google, "textAPI": textAPI,
		"lens": lens, "hint": hint,
	}
}

// detectAutoProxy 依次检查环境变量、系统代理设置和本机常见代理端口。
func detectAutoProxy() string {
	for _, k := range []string{"HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"} {
		if v := strings.TrimSpace(os.Getenv(k)); v != "" {
			if _, err := parseProxyURL(v); err == nil {
				return v
			}
		}
	}
	if p := systemProxy(); p != "" {
		return p
	}
	return probeLocalProxy()
}

// probeLocalProxy 快速并发探测常见本地代理端口（Clash / V2Ray / Surge 等）。
func probeLocalProxy() string {
	ports := []int{7890, 7897, 7891, 10809, 10808, 1080, 33210, 2080, 1086, 1087, 8888, 8080}
	var wg sync.WaitGroup
	ch := make(chan string, len(ports))
	for _, port := range ports {
		wg.Add(1)
		go func(port int) {
			defer wg.Done()
			addr := net.JoinHostPort("127.0.0.1", strconv.Itoa(port))
			conn, err := net.DialTimeout("tcp", addr, 260*time.Millisecond)
			if err != nil {
				return
			}
			defer conn.Close()
			_ = conn.SetDeadline(time.Now().Add(350 * time.Millisecond))
			_, err = io.WriteString(conn, "CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n")
			if err != nil {
				return
			}
			line, err := bufio.NewReader(conn).ReadString('\n')
			if err != nil {
				return
			}
			if strings.Contains(line, " 200 ") || strings.Contains(line, " 407 ") {
				ch <- "http://" + addr
			}
		}(port)
	}
	wg.Wait()
	close(ch)
	return <-ch
}

// translateHTTPClient 按代理配置构建用于谷歌翻译的 HTTP 客户端。
// noRedirect 为 true 时用于上传（需读取 302 Location），否则允许跟随重定向。
func translateHTTPClient(proxyURL string, noRedirect bool) (*http.Client, error) {
	dialer := &net.Dialer{Timeout: 8 * time.Second, KeepAlive: 30 * time.Second}
	tr := &http.Transport{
		DialContext:           dialer.DialContext,
		TLSHandshakeTimeout:   8 * time.Second,
		ResponseHeaderTimeout: 15 * time.Second,
		IdleConnTimeout:       30 * time.Second,
	}
	if strings.TrimSpace(proxyURL) != "" {
		u, err := parseProxyURL(proxyURL)
		if err != nil {
			return nil, err
		}
		if strings.HasPrefix(strings.ToLower(u.Scheme), "socks5") {
			sd := &socks5Dialer{proxy: u, parent: dialer}
			tr.DialContext = sd.dialContext
		} else {
			tr.Proxy = http.ProxyURL(u)
		}
	}
	c := &http.Client{Timeout: 25 * time.Second, Transport: tr}
	if noRedirect {
		c.CheckRedirect = func(req *http.Request, via []*http.Request) error {
			return http.ErrUseLastResponse
		}
	}
	return c, nil
}

func normalizeSystemProxyValue(raw string) string {
	if raw == "" {
		return ""
	}
	// 形如 "http=127.0.0.1:7890;https=127.0.0.1:7890;socks=127.0.0.1:1080"
	if strings.Contains(raw, "=") || strings.Contains(raw, ";") {
		parts := map[string]string{}
		for _, seg := range strings.Split(raw, ";") {
			kv := strings.SplitN(strings.TrimSpace(seg), "=", 2)
			if len(kv) == 2 {
				parts[strings.ToLower(strings.TrimSpace(kv[0]))] = strings.TrimSpace(kv[1])
			}
		}
		for _, k := range []string{"https", "http", "socks"} {
			if v := parts[k]; v != "" {
				if !strings.Contains(v, "://") {
					if k == "socks" {
						return "socks5://" + v
					}
					return "http://" + v
				}
				return v
			}
		}
		return ""
	}
	if !strings.Contains(raw, "://") {
		raw = "http://" + raw
	}
	return raw
}

// socks5Dialer 实现标准库不支持的 SOCKS5 代理（RFC 1928，支持用户名/密码）。
type socks5Dialer struct {
	proxy  *url.URL
	parent *net.Dialer
}

func (s *socks5Dialer) dialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	conn, err := s.parent.DialContext(ctx, "tcp", s.proxy.Host)
	if err != nil {
		return nil, err
	}
	if d, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(d)
	} else {
		_ = conn.SetDeadline(time.Now().Add(12 * time.Second))
	}
	user := s.proxy.User.Username()
	pass, _ := s.proxy.User.Password()
	methods := []byte{0x05, 0x01, 0x00}
	if user != "" || pass != "" {
		methods = []byte{0x05, 0x02, 0x00, 0x02}
	}
	if _, err := conn.Write(methods); err != nil {
		_ = conn.Close()
		return nil, err
	}
	resp := make([]byte, 2)
	if _, err := io.ReadFull(conn, resp); err != nil {
		_ = conn.Close()
		return nil, err
	}
	if resp[1] == 0x02 {
		auth := socks5Auth(user, pass)
		if auth == nil {
			_ = conn.Close()
			return nil, errors.New("SOCKS5 代理用户名或密码过长")
		}
		if _, err := conn.Write(auth); err != nil {
			_ = conn.Close()
			return nil, err
		}
		if _, err := io.ReadFull(conn, resp); err != nil || resp[1] != 0x00 {
			_ = conn.Close()
			return nil, errors.New("SOCKS5 代理认证失败")
		}
	} else if resp[1] != 0x00 {
		_ = conn.Close()
		return nil, fmt.Errorf("SOCKS5 代理不支持认证方式 0x%02x", resp[1])
	}
	host, portStr, err := net.SplitHostPort(addr)
	if err != nil {
		_ = conn.Close()
		return nil, err
	}
	portNum, err := strconv.Atoi(portStr)
	if err != nil || portNum < 0 || portNum > 65535 {
		_ = conn.Close()
		return nil, errors.New("目标端口无效")
	}
	req := []byte{0x05, 0x01, 0x00}
	if ip := net.ParseIP(host); ip != nil {
		if v4 := ip.To4(); v4 != nil {
			req = append(req, 0x01)
			req = append(req, v4...)
		} else {
			req = append(req, 0x04)
			req = append(req, ip.To16()...)
		}
	} else if len(host) <= 255 {
		req = append(req, 0x03, byte(len(host)))
		req = append(req, host...)
	} else {
		_ = conn.Close()
		return nil, errors.New("目标域名过长")
	}
	req = binary.BigEndian.AppendUint16(req, uint16(portNum))
	if _, err := conn.Write(req); err != nil {
		_ = conn.Close()
		return nil, err
	}
	head := make([]byte, 4)
	if _, err := io.ReadFull(conn, head); err != nil {
		_ = conn.Close()
		return nil, err
	}
	if head[1] != 0x00 {
		_ = conn.Close()
		return nil, fmt.Errorf("SOCKS5 代理连接失败（code %d）", head[1])
	}
	switch head[3] {
	case 0x01:
		_, err = io.ReadFull(conn, make([]byte, 4))
	case 0x04:
		_, err = io.ReadFull(conn, make([]byte, 16))
	case 0x03:
		var n [1]byte
		if _, err = io.ReadFull(conn, n[:]); err == nil {
			_, err = io.ReadFull(conn, make([]byte, int(n[0])))
		}
	default:
		err = errors.New("SOCKS5 代理返回未知地址类型")
	}
	if err == nil {
		_, err = io.ReadFull(conn, make([]byte, 2))
	}
	if err != nil {
		_ = conn.Close()
		return nil, err
	}
	_ = conn.SetDeadline(time.Time{})
	return conn, nil
}

func friendlyTranslateError(err error) error {
	if err == nil {
		return nil
	}
	msg := err.Error()
	if strings.Contains(msg, "context deadline exceeded") || strings.Contains(msg, "Client.Timeout") ||
		strings.Contains(msg, "i/o timeout") || strings.Contains(msg, "Timeout") {
		return fmt.Errorf("无法连接谷歌图片翻译（lens.google.com 超时）。国内网络通常无法直连 Google：请在弹窗「代理设置」中填写代理（如 http://127.0.0.1:7890），或开启系统代理 / VPN 后重试（原始错误：%s）", msg)
	}
	if strings.Contains(msg, "no such host") || strings.Contains(msg, "connection refused") ||
		strings.Contains(msg, "network is unreachable") {
		return fmt.Errorf("无法连接谷歌图片翻译，请检查网络与代理设置（原始错误：%s）", msg)
	}
	return err
}

// 供单元测试与 SOCKS5 实现使用的辅助编码。
func socks5Auth(user, pass string) []byte {
	if user == "" && pass == "" {
		return nil
	}
	if len(user) > 255 || len(pass) > 255 {
		return nil
	}
	out := []byte{0x01, byte(len(user))}
	out = append(out, user...)
	out = append(out, byte(len(pass)))
	out = append(out, pass...)
	return out
}
