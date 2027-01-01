// MarginNote Desktop (Windows / macOS) —— 单文件启动器 + 本地服务
//
// 和 Android 版共用同一套 web 资源（webassets/，由 build.sh / build-macos.sh 从 Android 工程同步），
// 通过 go:embed 打进可执行文件：
//   - 127.0.0.1 上的 HTTP 服务：静态资源、/__book/<id>.pdf（按引用直接读取原 PDF，Range 流式）、/__bookdata/<id>、/__api/*
//   - 书库数据保存在 %LOCALAPPDATA%\MarginNote（Windows）或 ~/Library/Application Support/MarginNote（macOS），
//     或用 --portable 时的 data 目录：library.json / data / exports；
//     导入 PDF 只在 library.json 里登记原文件路径（source），不复制副本；旧版留下的 books/ 副本作为兼容回退读取
//   - 用系统自带的 Chromium 系浏览器（Edge / Chrome 等）以 --app 模式打开独立窗口；窗口关闭即退出，不留后台进程
package main

import (
	"embed"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"sync/atomic"
	"syscall"
	"time"
)

//go:embed all:webassets
var webFS embed.FS

const (
	appName    = "MarginNote"
	appVersion = "3.6"
	basePort   = 17650
	portTries  = 16
)

func main() {
	// macOS 从 Finder 启动旧式应用时会附带 -psn_xxx 参数，忽略它，避免 flag 解析报错
	if len(os.Args) > 1 {
		filtered := make([]string, 0, len(os.Args))
		for _, arg := range os.Args {
			if strings.HasPrefix(arg, "-psn_") {
				continue
			}
			filtered = append(filtered, arg)
		}
		os.Args = filtered
	}

	portFlag := flag.Int("port", 0, "固定监听端口（默认从 17650 起自动选择）")
	dataFlag := flag.String("data", "", "数据目录（默认 %LOCALAPPDATA%\\MarginNote）")
	portableFlag := flag.Bool("portable", false, "便携模式：数据保存在程序同目录的 data 文件夹")
	serveOnly := flag.Bool("serve", false, "只启动本地服务并输出地址，不打开窗口（调试用）")
	flag.Parse()

	dataDir, err := resolveDataDir(*dataFlag, *portableFlag)
	if err != nil {
		fatal("无法准备数据目录：\n" + err.Error())
	}
	a, err := newApp(dataDir)
	if err != nil {
		fatal("初始化失败：\n" + err.Error())
	}
	defer a.Close()

	// 0) 命令行传入的 PDF（把文件拖到 exe 图标上 / 文件关联）：先导入书库，启动后直接打开它
	openQuery := ""
	for _, arg := range flag.Args() {
		if !strings.EqualFold(filepath.Ext(arg), ".pdf") {
			continue
		}
		if st, err := os.Stat(arg); err != nil || st.IsDir() {
			continue
		}
		meta, err := a.importDiskFile(arg)
		if err != nil {
			a.logf("import arg %s failed: %v", arg, err)
			continue
		}
		a.logf("import arg %s -> %s (%d bytes)", arg, meta.ID, meta.Size)
		openQuery = fmt.Sprintf("?open=%s&title=%s&size=%d&source=%s",
			url.QueryEscape(meta.ID), url.QueryEscape(meta.Title), meta.Size, url.QueryEscape(meta.Source))
		break
	}

	// 1) 选定端口；若端口上已经跑着一个 MarginNote，就把窗口指向它（单实例）
	var ln net.Listener
	port := 0
	start, end := basePort, basePort+portTries
	if *portFlag > 0 {
		start, end = *portFlag, *portFlag+1
	}
	for p := start; p < end; p++ {
		l, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", p))
		if err == nil {
			ln, port = l, p
			break
		}
		if isExistingInstance(p, a.client) {
			target := fmt.Sprintf("http://127.0.0.1:%d/index.html%s", p, openQuery)
			if *serveOnly {
				fmt.Println(target)
				return
			}
			_, _ = openAppWindow(target, a.browserDir(), false)
			return
		}
	}
	if ln == nil {
		fatal(fmt.Sprintf("端口 %d-%d 均被占用，无法启动本地服务。", start, end-1))
	}

	srv := &http.Server{Handler: a.routes()}
	go func() { _ = srv.Serve(ln) }()
	target := fmt.Sprintf("http://127.0.0.1:%d/index.html%s", port, openQuery)
	a.logf("started: %s data=%s version=%s", target, dataDir, appVersion)

	if *serveOnly {
		fmt.Println(target)
		sig := make(chan os.Signal, 1)
		signal.Notify(sig, os.Interrupt, syscall.SIGTERM)
		<-sig
		_ = srv.Close()
		return
	}

	procExited, err := openAppWindow(target, a.browserDir(), true)
	if err != nil {
		_ = srv.Close()
		fatal("无法启动浏览器窗口：\n" + err.Error() + "\n\n可以手动打开：\n" + target)
	}
	// 窗口关闭后退出：
	//   1) 页面关闭时 pagehide 会发 /__api/bye（2~3 秒内退出，最快）
	//   2) 浏览器进程已退出且 20 秒没有任何请求（兜底）
	//   3) 退回系统默认浏览器时，30 分钟无请求兜底
	a.waitExit(procExited)
	cleanupBrowser()
	_ = srv.Close()
	a.logf("exit")
}

// resolveDataDir 按优先级决定数据目录并确保可写。
func resolveDataDir(override string, portable bool) (string, error) {
	var dir string
	switch {
	case override != "":
		dir = override
	case portable || fileExists(filepath.Join(portableBaseDir(), "portable.txt")):
		dir = filepath.Join(portableBaseDir(), "data")
	default:
		dir = defaultDataDir()
	}
	abs, err := filepath.Abs(dir)
	if err == nil {
		dir = abs
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	probe := filepath.Join(dir, ".write-test")
	if err := os.WriteFile(probe, []byte("ok"), 0o644); err != nil {
		return "", fmt.Errorf("数据目录不可写：%s", dir)
	}
	_ = os.Remove(probe)
	return dir, nil
}

// waitExit 阻塞直到应退出为止。procExited 为 nil 表示无法感知浏览器进程（默认浏览器回退）。
func (a *app) waitExit(procExited <-chan struct{}) {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	exited := false
	for range ticker.C {
		// 1) 页面主动告别（关闭窗口时的 pagehide beacon）；若随后有页面重新加载会清掉该标记
		if b := atomic.LoadInt64(&a.byeAt); b != 0 && time.Since(time.Unix(0, b)) > 2*time.Second {
			return
		}
		if procExited != nil && !exited {
			select {
			case <-procExited:
				exited = true
			default:
			}
		}
		if procExited == nil {
			// 无法感知进程：页面关闭靠 bye，另外用较长的空闲兜底
			if time.Since(a.lastActivity()) > 30*time.Minute {
				return
			}
		} else if exited {
			// 进程已退出：空闲一段时间后退出（若窗口被移交给了已有浏览器进程，心跳会保持存活）
			if time.Since(a.lastActivity()) > 20*time.Second {
				return
			}
		}
	}
}

func exeDir() string {
	exe, err := os.Executable()
	if err != nil {
		return "."
	}
	if resolved, err := filepath.EvalSymlinks(exe); err == nil {
		exe = resolved
	}
	return filepath.Dir(exe)
}

func fileExists(p string) bool {
	st, err := os.Stat(p)
	return err == nil && !st.IsDir()
}

// isExistingInstance 探测某端口是否是另一个 MarginNote 服务。
func isExistingInstance(port int, client *http.Client) bool {
	resp, err := client.Get(fmt.Sprintf("http://127.0.0.1:%d/__api/ping", port))
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return false
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 2048))
	if err != nil {
		return false
	}
	return strings.Contains(string(body), `"app":"MarginNote"`)
}
