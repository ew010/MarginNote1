package main

import (
	"bytes"
	"crypto/md5"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// 截图翻译的文本翻译引擎配置。
// google / microsoft / baidu / youdao / deepl / deeplx：机器翻译；
// ai：OpenAI 兼容的大模型翻译接口（OpenAI / DeepSeek / Gemini / Claude / 硅基流动 / Ollama 等）。
type translateEngineConfig struct {
	Engine       string `json:"engine"` // google | microsoft | baidu | youdao | deepl | deeplx | ai
	BaiduAppID   string `json:"baiduAppId"`
	BaiduSecret  string `json:"baiduSecret"`
	YoudaoAppID  string `json:"youdaoAppId"`
	YoudaoSecret string `json:"youdaoSecret"`
	DeeplAPIKey  string `json:"deeplApiKey"`
	DeeplxURL    string `json:"deeplxUrl"`
	DeeplxKey    string `json:"deeplxApiKey"`
	AIBaseURL    string `json:"aiBaseUrl"`
	AIAPIKey     string `json:"aiApiKey"`
	AIModel      string `json:"aiModel"`
}

func normalizeTranslateEngine(e string) string {
	switch strings.ToLower(strings.TrimSpace(e)) {
	case "microsoft":
		return "microsoft"
	case "baidu":
		return "baidu"
	case "youdao":
		return "youdao"
	case "deepl":
		return "deepl"
	case "deeplx":
		return "deeplx"
	case "ai":
		return "ai"
	default:
		return "google"
	}
}

func translateEnginePath(dataDir string) string {
	return filepath.Join(dataDir, "translate_engine.json")
}

func readTranslateEngineConfig(dataDir string) translateEngineConfig {
	cfg := translateEngineConfig{Engine: "google"}
	raw, err := os.ReadFile(translateEnginePath(dataDir))
	if err != nil {
		return cfg
	}
	_ = json.Unmarshal(raw, &cfg)
	cfg.Engine = normalizeTranslateEngine(cfg.Engine)
	cfg.BaiduAppID = strings.TrimSpace(cfg.BaiduAppID)
	cfg.BaiduSecret = strings.TrimSpace(cfg.BaiduSecret)
	cfg.YoudaoAppID = strings.TrimSpace(cfg.YoudaoAppID)
	cfg.YoudaoSecret = strings.TrimSpace(cfg.YoudaoSecret)
	cfg.DeeplAPIKey = strings.TrimSpace(cfg.DeeplAPIKey)
	cfg.DeeplxURL = strings.TrimSpace(cfg.DeeplxURL)
	cfg.DeeplxKey = strings.TrimSpace(cfg.DeeplxKey)
	cfg.AIBaseURL = strings.TrimSpace(cfg.AIBaseURL)
	cfg.AIAPIKey = strings.TrimSpace(cfg.AIAPIKey)
	cfg.AIModel = strings.TrimSpace(cfg.AIModel)
	return cfg
}

func writeTranslateEngineConfig(dataDir string, cfg translateEngineConfig) error {
	cfg.Engine = normalizeTranslateEngine(cfg.Engine)
	cfg.BaiduAppID = strings.TrimSpace(cfg.BaiduAppID)
	cfg.BaiduSecret = strings.TrimSpace(cfg.BaiduSecret)
	cfg.YoudaoAppID = strings.TrimSpace(cfg.YoudaoAppID)
	cfg.YoudaoSecret = strings.TrimSpace(cfg.YoudaoSecret)
	cfg.DeeplAPIKey = strings.TrimSpace(cfg.DeeplAPIKey)
	cfg.DeeplxURL = strings.TrimSpace(cfg.DeeplxURL)
	cfg.DeeplxKey = strings.TrimSpace(cfg.DeeplxKey)
	cfg.AIBaseURL = strings.TrimSpace(cfg.AIBaseURL)
	cfg.AIAPIKey = strings.TrimSpace(cfg.AIAPIKey)
	cfg.AIModel = strings.TrimSpace(cfg.AIModel)
	raw, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(translateEnginePath(dataDir), raw, 0o600)
}

// GET  /__api/translate/engine        读取翻译服务配置
// POST /__api/translate/engine        保存翻译服务配置
// POST /__api/translate/engine/test   用当前（或请求里临时给出的）配置试译一句
func (a *app) apiTranslateEngine(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"ok":     true,
			"config": readTranslateEngineConfig(a.dataDir),
		})
	case http.MethodPost:
		var cfg translateEngineConfig
		if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&cfg); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]interface{}{"ok": false, "error": "无效的请求"})
			return
		}
		if err := writeTranslateEngineConfig(a.dataDir, cfg); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]interface{}{"ok": false, "error": "保存翻译服务配置失败：" + err.Error()})
			return
		}
		saved := readTranslateEngineConfig(a.dataDir)
		a.logf("translate engine saved: %s", saved.Engine)
		writeJSON(w, http.StatusOK, map[string]interface{}{"ok": true, "config": saved})
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

func (a *app) apiTranslateEngineTest(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var req struct {
		Engine       string `json:"engine"`
		BaiduAppID   string `json:"baiduAppId"`
		BaiduSecret  string `json:"baiduSecret"`
		YoudaoAppID  string `json:"youdaoAppId"`
		YoudaoSecret string `json:"youdaoSecret"`
		DeeplAPIKey  string `json:"deeplApiKey"`
		DeeplxURL    string `json:"deeplxUrl"`
		DeeplxKey    string `json:"deeplxApiKey"`
		AIBaseURL    string `json:"aiBaseUrl"`
		AIAPIKey     string `json:"aiApiKey"`
		AIModel      string `json:"aiModel"`
		Q            string `json:"q"`
		TL           string `json:"tl"`
	}
	_ = json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&req)

	cfg := readTranslateEngineConfig(a.dataDir)
	if v := strings.TrimSpace(req.Engine); v != "" {
		cfg.Engine = normalizeTranslateEngine(v)
	}
	if v := strings.TrimSpace(req.BaiduAppID); v != "" {
		cfg.BaiduAppID = v
	}
	if v := strings.TrimSpace(req.BaiduSecret); v != "" {
		cfg.BaiduSecret = v
	}
	if v := strings.TrimSpace(req.YoudaoAppID); v != "" {
		cfg.YoudaoAppID = v
	}
	if v := strings.TrimSpace(req.YoudaoSecret); v != "" {
		cfg.YoudaoSecret = v
	}
	if v := strings.TrimSpace(req.DeeplAPIKey); v != "" {
		cfg.DeeplAPIKey = v
	}
	if v := strings.TrimSpace(req.DeeplxURL); v != "" {
		cfg.DeeplxURL = v
	}
	if v := strings.TrimSpace(req.DeeplxKey); v != "" {
		cfg.DeeplxKey = v
	}
	if v := strings.TrimSpace(req.AIBaseURL); v != "" {
		cfg.AIBaseURL = v
	}
	if v := strings.TrimSpace(req.AIAPIKey); v != "" {
		cfg.AIAPIKey = v
	}
	if v := strings.TrimSpace(req.AIModel); v != "" {
		cfg.AIModel = v
	}
	engine := cfg.Engine
	q := strings.TrimSpace(req.Q)
	if q == "" {
		q = "Hello, world!"
	}
	tl := strings.TrimSpace(req.TL)
	if tl == "" {
		tl = "zh-CN"
	}
	text, detected, err := translateTextWithEngine(cfg, engine, q, "auto", tl, a.translateProxyURL())
	if err != nil {
		a.logf("translate engine test failed (engine=%s): %v", engine, err)
		writeJSON(w, http.StatusOK, map[string]interface{}{"ok": false, "engine": engine, "error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"ok": true, "engine": engine, "text": text, "detected": detected,
	})
}

// translateTextWithEngine 按引擎分发文本翻译。engine 为空时退回配置里的引擎。
func translateTextWithEngine(cfg translateEngineConfig, engine, q, sl, tl, proxyURL string) (string, string, error) {
	q = strings.TrimSpace(q)
	if q == "" {
		return "", "", errors.New("没有可翻译的文字")
	}
	if strings.TrimSpace(engine) == "" {
		engine = cfg.Engine
	}
	if strings.TrimSpace(sl) == "" {
		sl = "auto"
	}
	if strings.TrimSpace(tl) == "" {
		tl = "zh-CN"
	}
	switch normalizeTranslateEngine(engine) {
	case "microsoft":
		return microsoftTranslate(q, sl, tl, proxyURL)
	case "baidu":
		if cfg.BaiduAppID == "" || cfg.BaiduSecret == "" {
			return "", "", errors.New("尚未填写百度翻译 APP ID / 密钥，请点「翻译服务设置」填写")
		}
		return baiduTranslate(cfg.BaiduAppID, cfg.BaiduSecret, q, sl, tl)
	case "youdao":
		if cfg.YoudaoAppID == "" || cfg.YoudaoSecret == "" {
			return "", "", errors.New("尚未填写有道应用 ID / 应用密钥，请点「翻译服务设置」填写")
		}
		return youdaoTranslate(cfg.YoudaoAppID, cfg.YoudaoSecret, q, sl, tl)
	case "deepl":
		if cfg.DeeplAPIKey == "" {
			return "", "", errors.New("尚未填写 DeepL API Key，请点「翻译服务设置」填写")
		}
		return deeplTranslate(cfg.DeeplAPIKey, q, sl, tl, proxyURL)
	case "deeplx":
		if cfg.DeeplxURL == "" {
			return "", "", errors.New("尚未填写 DeepLX 接口地址，请点「翻译服务设置」填写")
		}
		return deeplxTranslate(cfg.DeeplxURL, cfg.DeeplxKey, q, sl, tl, proxyURL)
	case "ai":
		if cfg.AIBaseURL == "" || cfg.AIModel == "" {
			return "", "", errors.New("尚未填写 AI 接口地址（Base URL）和模型名，请点「翻译服务设置」填写")
		}
		return aiTranslate(cfg.AIBaseURL, cfg.AIAPIKey, cfg.AIModel, q, sl, tl, proxyURL)
	default:
		return googleTranslate(q, sl, tl, proxyURL)
	}
}

// 新增翻译服务端点（可用环境变量覆盖，便于自建/测试）。
var (
	microsoftTranslateURL = envOr("MN_MS_TRANSLATE", "https://edge.microsoft.com/translate/translatetext")
	deeplFreeTranslateURL = envOr("MN_DEEPL_FREE_URL", "https://api-free.deepl.com/v2/translate")
	deeplProTranslateURL  = envOr("MN_DEEPL_PRO_URL", "https://api.deepl.com/v2/translate")
)

func microsoftLang(code string) string {
	switch strings.ToLower(strings.TrimSpace(code)) {
	case "", "auto":
		return "auto"
	case "zh-cn", "zh-hans", "zh":
		return "zh-Hans"
	case "zh-tw", "zh-hk", "zh-hant":
		return "zh-Hant"
	case "en", "en-us", "en-gb":
		return "en"
	case "ja", "jp":
		return "ja"
	case "ko", "kr":
		return "ko"
	case "fr":
		return "fr"
	case "de":
		return "de"
	case "es":
		return "es"
	case "ru":
		return "ru"
	default:
		return code
	}
}

func deeplLang(code string, target bool) string {
	switch strings.ToLower(strings.TrimSpace(code)) {
	case "", "auto":
		return "auto"
	case "zh-cn", "zh-hans", "zh":
		if target {
			return "ZH-HANS"
		}
		return "ZH"
	case "zh-tw", "zh-hk", "zh-hant":
		if target {
			return "ZH-HANT"
		}
		return "ZH"
	case "en", "en-us", "en-gb":
		return "EN"
	case "ja", "jp":
		return "JA"
	case "ko", "kr":
		return "KO"
	case "fr":
		return "FR"
	case "de":
		return "DE"
	case "es":
		return "ES"
	case "ru":
		return "RU"
	default:
		return strings.ToUpper(strings.TrimSpace(code))
	}
}

func deeplxLang(code string) string {
	switch strings.ToLower(strings.TrimSpace(code)) {
	case "", "auto":
		return "auto"
	case "zh-cn", "zh-hans", "zh":
		return "ZH"
	case "zh-tw", "zh-hk", "zh-hant":
		return "ZH-HANT"
	case "en", "en-us", "en-gb":
		return "EN"
	case "ja", "jp":
		return "JA"
	case "ko", "kr":
		return "KO"
	case "fr":
		return "FR"
	case "de":
		return "DE"
	case "es":
		return "ES"
	case "ru":
		return "RU"
	default:
		return strings.ToUpper(strings.TrimSpace(code))
	}
}

func aiChatCompletionsURL(base string) string {
	u := strings.TrimRight(strings.TrimSpace(base), "/")
	low := strings.ToLower(u)
	if strings.HasSuffix(low, "/chat/completions") {
		return u
	}
	if strings.HasSuffix(low, "/openai") || regexp.MustCompile(`/v\d+[a-z0-9]*$`).MatchString(low) {
		return u + "/chat/completions"
	}
	return u + "/v1/chat/completions"
}

func aiTargetName(tl string) string {
	switch strings.ToLower(strings.TrimSpace(tl)) {
	case "", "zh", "zh-cn", "zh-hans":
		return "Simplified Chinese (简体中文)"
	case "zh-tw", "zh-hk", "zh-hant":
		return "Traditional Chinese (繁體中文)"
	case "en", "en-us", "en-gb":
		return "English"
	case "ja", "jp":
		return "Japanese (日本語)"
	case "ko", "kr":
		return "Korean (한국어)"
	case "fr":
		return "French (Français)"
	case "de":
		return "German (Deutsch)"
	case "es":
		return "Spanish (Español)"
	case "ru":
		return "Russian (Русский)"
	default:
		return tl
	}
}

func extractAPIError(body []byte) string {
	t := strings.TrimSpace(string(body))
	if t == "" {
		return ""
	}
	var obj map[string]interface{}
	if err := json.Unmarshal(body, &obj); err == nil {
		if errObj, ok := obj["error"].(map[string]interface{}); ok {
			if m, ok := errObj["message"].(string); ok && strings.TrimSpace(m) != "" {
				return strings.TrimSpace(m)
			}
		}
		if m, ok := obj["error"].(string); ok && strings.TrimSpace(m) != "" {
			return strings.TrimSpace(m)
		}
		for _, k := range []string{"message", "msg", "error_msg", "detail"} {
			if m, ok := obj[k].(string); ok && strings.TrimSpace(m) != "" {
				return strings.TrimSpace(m)
			}
		}
	}
	runes := []rune(t)
	if len(runes) > 240 {
		return string(runes[:240]) + "…"
	}
	return t
}

func postJSONBody(client *http.Client, endpoint string, body []byte, headers map[string]string) ([]byte, error) {
	req, err := http.NewRequest(http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json; charset=UTF-8")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "MarginNote/"+appVersion)
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg := extractAPIError(raw)
		if msg == "" {
			msg = resp.Status
		}
		return nil, fmt.Errorf("HTTP %d：%s", resp.StatusCode, msg)
	}
	return raw, nil
}

// microsoftTranslate 调用微软 Edge 免费翻译接口（无需 API Key）。
func microsoftTranslate(q, sl, tl, proxyURL string) (string, string, error) {
	if strings.TrimSpace(q) == "" {
		return "", "", errors.New("没有可翻译的文字")
	}
	from := "auto"
	if s := strings.TrimSpace(sl); s != "" && !strings.EqualFold(s, "auto") {
		from = microsoftLang(s)
	}
	if strings.EqualFold(from, "auto") {
		from = ""
	}
	to := microsoftLang(tl)
	if to == "auto" || to == "" {
		to = "zh-Hans"
	}
	client, err := translateHTTPClient(proxyURL, false)
	if err != nil {
		return "", "", err
	}
	chunks := splitTranslateChunks(strings.TrimSpace(q), 1400)
	var out []string
	detected := ""
	for _, chunk := range chunks {
		payload, _ := json.Marshal([]string{chunk})
		endpoint := microsoftTranslateURL + "?from=" + url.QueryEscape(from) + "&to=" + url.QueryEscape(to) + "&isEnterpriseClient=false"
		raw, err := postJSONBody(client, endpoint, payload, nil)
		if err != nil {
			return "", "", errors.New("无法连接微软翻译：" + err.Error())
		}
		var resp []struct {
			DetectedLanguage struct {
				Language string `json:"language"`
			} `json:"detectedLanguage"`
			Translations []struct {
				Text string `json:"text"`
			} `json:"translations"`
		}
		if err := json.Unmarshal(raw, &resp); err != nil || len(resp) == 0 || len(resp[0].Translations) == 0 {
			return "", "", errors.New("微软翻译未返回译文")
		}
		out = append(out, html.UnescapeString(resp[0].Translations[0].Text))
		if detected == "" {
			detected = resp[0].DetectedLanguage.Language
		}
	}
	return strings.Join(out, "\n"), detected, nil
}

// deeplTranslate 调用 DeepL 官方 API（Free Key 以 :fx 结尾走 api-free，否则走 api）。
func deeplTranslate(apiKey, q, sl, tl, proxyURL string) (string, string, error) {
	if strings.TrimSpace(q) == "" {
		return "", "", errors.New("没有可翻译的文字")
	}
	apiKey = strings.TrimSpace(apiKey)
	endpoint := deeplProTranslateURL
	if strings.HasSuffix(apiKey, ":fx") {
		endpoint = deeplFreeTranslateURL
	}
	client, err := translateHTTPClient(proxyURL, false)
	if err != nil {
		return "", "", err
	}
	headers := map[string]string{"Authorization": "DeepL-Auth-Key " + apiKey}
	from := ""
	if s := strings.TrimSpace(sl); s != "" && !strings.EqualFold(s, "auto") {
		from = deeplLang(s, false)
	}
	to := deeplLang(tl, true)
	if to == "auto" || to == "" {
		to = "ZH-HANS"
	}
	chunks := splitTranslateChunks(strings.TrimSpace(q), 1200)
	var out []string
	detected := ""
	for _, chunk := range chunks {
		payloadMap := map[string]interface{}{
			"text":        []string{chunk},
			"target_lang": to,
		}
		if from != "" {
			payloadMap["source_lang"] = from
		}
		payload, _ := json.Marshal(payloadMap)
		raw, err := postJSONBody(client, endpoint, payload, headers)
		if err != nil {
			return "", "", errors.New("无法连接 DeepL：" + err.Error())
		}
		var resp struct {
			Translations []struct {
				Text               string `json:"text"`
				DetectedSourceLang string `json:"detected_source_language"`
			} `json:"translations"`
		}
		if err := json.Unmarshal(raw, &resp); err != nil || len(resp.Translations) == 0 {
			return "", "", errors.New("DeepL 未返回译文")
		}
		out = append(out, resp.Translations[0].Text)
		if detected == "" {
			detected = resp.Translations[0].DetectedSourceLang
		}
	}
	return strings.Join(out, "\n"), detected, nil
}

// deeplxTranslate 调用 DeepLX 服务（自建或公共端点，URL 可含 {{apiKey}} 占位符）。
func deeplxTranslate(endpoint, apiKey, q, sl, tl, proxyURL string) (string, string, error) {
	if strings.TrimSpace(q) == "" {
		return "", "", errors.New("没有可翻译的文字")
	}
	endpoint = strings.TrimSpace(endpoint)
	if strings.Contains(endpoint, "{{apiKey}}") {
		apiKey = strings.TrimSpace(apiKey)
		if apiKey == "" {
			return "", "", errors.New("DeepLX 地址包含 {{apiKey}} 占位符，请填写访问密钥")
		}
		endpoint = strings.ReplaceAll(endpoint, "{{apiKey}}", apiKey)
	}
	from := "auto"
	if s := strings.TrimSpace(sl); s != "" && !strings.EqualFold(s, "auto") {
		from = deeplxLang(s)
	}
	to := deeplxLang(tl)
	if to == "auto" || to == "" {
		to = "ZH"
	}
	client, err := translateHTTPClient(proxyURL, false)
	if err != nil {
		return "", "", err
	}
	chunks := splitTranslateChunks(strings.TrimSpace(q), 1200)
	var out []string
	for _, chunk := range chunks {
		payload, _ := json.Marshal(map[string]interface{}{
			"text":        chunk,
			"source_lang": from,
			"target_lang": to,
		})
		raw, err := postJSONBody(client, endpoint, payload, nil)
		if err != nil {
			return "", "", errors.New("无法连接 DeepLX：" + err.Error())
		}
		var resp struct {
			Code    int             `json:"code"`
			Message string          `json:"message"`
			Data    json.RawMessage `json:"data"`
		}
		if err := json.Unmarshal(raw, &resp); err != nil {
			return "", "", errors.New("DeepLX 返回数据无法解析")
		}
		if resp.Code != 0 && resp.Code != 200 {
			msg := resp.Message
			if msg == "" {
				msg = fmt.Sprintf("DeepLX 返回错误码 %d", resp.Code)
			}
			return "", "", errors.New(msg)
		}
		var text string
		if err := json.Unmarshal(resp.Data, &text); err != nil || strings.TrimSpace(text) == "" {
			return "", "", errors.New("DeepLX 未返回译文")
		}
		out = append(out, text)
	}
	return strings.Join(out, "\n"), "", nil
}

// aiTranslate 调用 OpenAI 兼容的 /chat/completions 接口（覆盖 OpenAI/DeepSeek/Gemini/Claude/硅基流动/Ollama 等）。
func aiTranslate(baseURL, apiKey, model, q, sl, tl, proxyURL string) (string, string, error) {
	if strings.TrimSpace(q) == "" {
		return "", "", errors.New("没有可翻译的文字")
	}
	baseURL = strings.TrimSpace(baseURL)
	model = strings.TrimSpace(model)
	if baseURL == "" || model == "" {
		return "", "", errors.New("尚未填写 AI 接口地址（Base URL）和模型名")
	}
	endpoint := aiChatCompletionsURL(baseURL)
	client, err := translateHTTPClient(proxyURL, false)
	if err != nil {
		return "", "", err
	}
	client.Timeout = 90 * time.Second
	headers := map[string]string{}
	if k := strings.TrimSpace(apiKey); k != "" {
		headers["Authorization"] = "Bearer " + k
	}
	targetName := aiTargetName(tl)
	systemPrompt := "You are a professional translator. Translate the user's text into " + targetName +
		". Keep the meaning accurate and natural, preserve line breaks, numbers, punctuation and formatting. Output only the translation, with no explanation or extra text."
	chunks := splitTranslateChunks(strings.TrimSpace(q), 3000)
	var out []string
	for _, chunk := range chunks {
		payload, _ := json.Marshal(map[string]interface{}{
			"model": model,
			"messages": []map[string]string{
				{"role": "system", "content": systemPrompt},
				{"role": "user", "content": chunk},
			},
			"temperature": 0.2,
			"stream":      false,
		})
		raw, err := postJSONBody(client, endpoint, payload, headers)
		if err != nil {
			return "", "", errors.New("AI 翻译请求失败：" + err.Error())
		}
		var resp struct {
			Choices []struct {
				Message struct {
					Content string `json:"content"`
				} `json:"message"`
			} `json:"choices"`
		}
		if err := json.Unmarshal(raw, &resp); err != nil {
			return "", "", errors.New("AI 翻译返回数据无法解析")
		}
		if len(resp.Choices) == 0 {
			msg := extractAPIError(raw)
			if msg == "" {
				msg = "AI 翻译未返回结果"
			}
			return "", "", errors.New(msg)
		}
		text := strings.TrimSpace(resp.Choices[0].Message.Content)
		if text == "" {
			return "", "", errors.New("AI 翻译未返回译文")
		}
		out = append(out, text)
	}
	return strings.Join(out, "\n"), "", nil
}

// 国内翻译接口地址（可用环境变量覆盖，便于自建/测试）。
var (
	baiduTranslateURL  = envOr("MN_BAIDU_URL", "https://fanyi-api.baidu.com/api/trans/vip/translate")
	youdaoTranslateURL = envOr("MN_YOUDAO_URL", "https://openapi.youdao.com/api")
	cnTranslateClient  = &http.Client{
		Timeout:   15 * time.Second,
		Transport: &http.Transport{Proxy: nil}, // 国内接口直连，不走系统代理
	}
)

func baiduLang(code string) string {
	switch strings.ToLower(strings.TrimSpace(code)) {
	case "", "auto":
		return "auto"
	case "zh-cn", "zh-hans", "zh":
		return "zh"
	case "zh-tw", "zh-hk", "zh-hant":
		return "cht"
	case "en", "en-us", "en-gb":
		return "en"
	case "ja", "jp":
		return "jp"
	case "ko", "kr":
		return "kor"
	case "fr":
		return "fra"
	case "de":
		return "de"
	case "es":
		return "spa"
	case "ru":
		return "ru"
	default:
		return code
	}
}

func youdaoLang(code string) string {
	switch strings.ToLower(strings.TrimSpace(code)) {
	case "", "auto":
		return "auto"
	case "zh-cn", "zh-hans", "zh":
		return "zh-CHS"
	case "zh-tw", "zh-hk", "zh-hant":
		return "zh-CHT"
	case "en", "en-us", "en-gb":
		return "en"
	case "ja", "jp":
		return "ja"
	case "ko", "kr":
		return "ko"
	case "fr":
		return "fr"
	case "de":
		return "de"
	case "es":
		return "es"
	case "ru":
		return "ru"
	default:
		return code
	}
}

func md5Hex(s string) string {
	sum := md5.Sum([]byte(s))
	return hex.EncodeToString(sum[:])
}

func sha256Hex(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

// 有道 v3 签名要求：长度超过 20 时取前 10 + 长度 + 后 10。
func youdaoTruncate(q string) string {
	runes := []rune(q)
	if len(runes) <= 20 {
		return q
	}
	return string(runes[:10]) + strconv.Itoa(len(runes)) + string(runes[len(runes)-10:])
}

func postForm(client *http.Client, endpoint string, form url.Values) ([]byte, error) {
	req, err := http.NewRequest(http.MethodPost, endpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("User-Agent", "MarginNote/"+appVersion)
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return body, nil
}

// jsonScalarString 兼容 error_code / errorCode 既可能是字符串也可能是数字。
func jsonScalarString(raw json.RawMessage) string {
	s := strings.TrimSpace(string(raw))
	if s == "" || s == "null" {
		return ""
	}
	var str string
	if err := json.Unmarshal(raw, &str); err == nil {
		return strings.TrimSpace(str)
	}
	return strings.Trim(s, `"`)
}

func baiduErrorText(code string) string {
	switch code {
	case "52001":
		return "百度翻译请求超时，请稍后重试"
	case "52002":
		return "百度翻译系统错误，请稍后重试"
	case "52003":
		return "百度翻译未授权：请检查 APP ID 是否填写正确"
	case "54000":
		return "百度翻译必填参数为空：请检查 APP ID 和密钥"
	case "54001":
		return "百度翻译签名错误：请检查密钥是否填写正确"
	case "54003":
		return "百度翻译访问频率受限，请稍后再试"
	case "54004":
		return "百度翻译账户余额不足"
	case "54005":
		return "百度翻译长文本请求过于频繁，请稍后再试"
	case "58000":
		return "百度翻译拒绝访问：客户端 IP 不在白名单内（请清空开放平台的 IP 白名单）"
	case "58001":
		return "百度翻译不支持该语言方向"
	case "58002":
		return "百度翻译服务已关闭，请在百度翻译控制台开启"
	case "90107":
		return "百度翻译认证未通过或未生效，请先完成实名认证"
	default:
		return "百度翻译返回错误"
	}
}

func youdaoErrorText(code string) string {
	switch code {
	case "101":
		return "有道翻译缺少必填参数"
	case "108":
		return "有道翻译应用 ID 无效，请检查应用 ID"
	case "110":
		return "有道翻译无相关服务，请在有道智云控制台开通文本翻译"
	case "113":
		return "有道翻译每秒访问超限，请稍后再试"
	case "202":
		return "有道翻译签名校验失败，请检查应用密钥"
	case "203":
		return "有道翻译拒绝访问：IP 不在可访问列表"
	case "205":
		return "有道翻译请求过于频繁"
	case "401":
		return "有道翻译账户已欠费"
	case "411":
		return "有道翻译访问频率受限"
	case "412":
		return "有道翻译长请求过于频繁"
	default:
		return "有道翻译返回错误"
	}
}

// baiduTranslate 调用百度通用文本翻译（MD5 签名）。
func baiduTranslate(appID, secret, q, sl, tl string) (string, string, error) {
	from := "auto"
	if s := strings.TrimSpace(sl); s != "" && !strings.EqualFold(s, "auto") {
		from = baiduLang(s)
	}
	to := baiduLang(tl)
	if to == "auto" {
		to = "zh"
	}
	chunks := splitTranslateChunks(q, 1200)
	var out []string
	var detected string
	for i, chunk := range chunks {
		if i > 0 {
			time.Sleep(550 * time.Millisecond) // 免费版 QPS=1，避免触发 54003
		}
		salt := strconv.FormatInt(time.Now().UnixNano(), 10)
		form := url.Values{}
		form.Set("q", chunk)
		form.Set("from", from)
		form.Set("to", to)
		form.Set("appid", appID)
		form.Set("salt", salt)
		form.Set("sign", md5Hex(appID+chunk+salt+secret))
		body, err := postForm(cnTranslateClient, baiduTranslateURL, form)
		if err != nil {
			return "", "", errors.New("无法连接百度翻译：" + err.Error())
		}
		var resp struct {
			From        string                      `json:"from"`
			To          string                      `json:"to"`
			TransResult []struct{ Src, Dst string } `json:"trans_result"`
			ErrorCode   json.RawMessage             `json:"error_code"`
			ErrorMsg    string                      `json:"error_msg"`
		}
		if err := json.Unmarshal(body, &resp); err != nil {
			return "", "", errors.New("百度翻译返回数据无法解析")
		}
		if code := jsonScalarString(resp.ErrorCode); code != "" && code != "0" && code != "52000" {
			return "", "", fmt.Errorf("%s（错误码 %s）", baiduErrorText(code), code)
		}
		var segs []string
		for _, tr := range resp.TransResult {
			segs = append(segs, tr.Dst)
		}
		if len(segs) == 0 {
			return "", "", errors.New("百度翻译未返回译文")
		}
		out = append(out, strings.Join(segs, "\n"))
		if detected == "" {
			detected = resp.From
		}
	}
	return strings.Join(out, "\n"), detected, nil
}

// youdaoTranslate 调用有道智云文本翻译（v3 sha256 签名）。
func youdaoTranslate(appKey, appSecret, q, sl, tl string) (string, string, error) {
	from := "auto"
	if s := strings.TrimSpace(sl); s != "" && !strings.EqualFold(s, "auto") {
		from = youdaoLang(s)
	}
	to := youdaoLang(tl)
	if to == "auto" {
		to = "zh-CHS"
	}
	chunks := splitTranslateChunks(q, 1200)
	var out []string
	var detected string
	for i, chunk := range chunks {
		if i > 0 {
			time.Sleep(350 * time.Millisecond)
		}
		salt := strconv.FormatInt(time.Now().UnixNano(), 10)
		curtime := strconv.FormatInt(time.Now().Unix(), 10)
		sign := sha256Hex(appKey + youdaoTruncate(chunk) + salt + curtime + appSecret)
		form := url.Values{}
		form.Set("q", chunk)
		form.Set("from", from)
		form.Set("to", to)
		form.Set("appKey", appKey)
		form.Set("salt", salt)
		form.Set("sign", sign)
		form.Set("signType", "v3")
		form.Set("curtime", curtime)
		body, err := postForm(cnTranslateClient, youdaoTranslateURL, form)
		if err != nil {
			return "", "", errors.New("无法连接有道翻译：" + err.Error())
		}
		var resp struct {
			ErrorCode   json.RawMessage `json:"errorCode"`
			Translation []string        `json:"translation"`
			L           string          `json:"l"`
		}
		if err := json.Unmarshal(body, &resp); err != nil {
			return "", "", errors.New("有道翻译返回数据无法解析")
		}
		if code := jsonScalarString(resp.ErrorCode); code != "" && code != "0" {
			return "", "", fmt.Errorf("%s（错误码 %s）", youdaoErrorText(code), code)
		}
		if len(resp.Translation) == 0 {
			return "", "", errors.New("有道翻译未返回译文")
		}
		out = append(out, strings.Join(resp.Translation, "\n"))
		if detected == "" {
			detected = resp.L
		}
	}
	return strings.Join(out, "\n"), detected, nil
}
