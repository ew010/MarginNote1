//go:build darwin

package main

import (
	"os/exec"
	"strings"
)

// systemProxy 解析 macOS 的 scutil --proxy 输出。
func systemProxy() string {
	out, err := exec.Command("scutil", "--proxy").Output()
	if err != nil {
		return ""
	}
	vals := map[string]string{}
	for _, line := range strings.Split(string(out), "\n") {
		line = strings.TrimSpace(line)
		idx := strings.Index(line, ":")
		if idx < 0 {
			continue
		}
		k := strings.TrimSpace(line[:idx])
		v := strings.TrimSpace(line[idx+1:])
		if v != "" && v != "<array>" {
			vals[k] = v
		}
	}
	join := func(hostKey, portKey string) string {
		host := vals[hostKey]
		if host == "" {
			return ""
		}
		if strings.Contains(host, ":") {
			return "http://" + host
		}
		if port := vals[portKey]; port != "" {
			return "http://" + host + ":" + port
		}
		return "http://" + host + ":80"
	}
	for _, pair := range [][2]string{{"HTTPSProxy", "HTTPSPort"}, {"HTTPProxy", "HTTPPort"}} {
		if p := join(pair[0], pair[1]); p != "" {
			return p
		}
	}
	if s := vals["SOCKSPROXY"]; s != "" {
		if !strings.Contains(s, "://") {
			return "socks5://" + s
		}
		return s
	}
	return ""
}
