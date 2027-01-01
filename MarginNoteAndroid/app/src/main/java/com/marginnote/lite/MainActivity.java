package com.marginnote.lite;

import android.app.Activity;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Matrix;
import android.media.ExifInterface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.Authenticator;
import java.net.HttpURLConnection;
import java.net.PasswordAuthentication;
import java.net.Proxy;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.URLEncoder;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * MarginNote Lite 的 Android 外壳：
 *  WebView 承载本地 http://127.0.0.1 服务上的离线 Web App，
 *  并通过 JavascriptInterface 提供「书架存储 / 导入 PDF / 选择图片 / 保存导出文件」等原生能力。
 */
public class MainActivity extends Activity {

    private static final String TAG = "MarginNote";
    private static final int REQ_FILE_CHOOSER = 1001;
    private static final int REQ_PICK_PDFS = 1002;
    private static final int REQ_PICK_IMAGES = 1003;
    private static final int MAX_PICK_IMAGES = 9;
    private static final int IMAGE_MAX_SIDE = 1280;
    private static final int IMAGE_QUALITY = 82;

    private WebView webView;
    private AssetWebServer server;
    private LibraryStore library;
    private ValueCallback<Uri[]> pendingFileCallback;
    private String pendingImportFolderId = "";
    private String pendingImageRequestId = "";
    private boolean pageLoaded = false;
    private int importSeq = 0;
    private final List<String> pendingImports = new ArrayList<>();
    private final ExecutorService io = Executors.newSingleThreadExecutor();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        library = new LibraryStore(this);
        server = new AssetWebServer(this, library);
        try {
            server.start();
        } catch (Exception e) {
            Toast.makeText(this, "本地服务启动失败: " + e.getMessage(), Toast.LENGTH_LONG).show();
            finish();
            return;
        }

        FrameLayout root = new FrameLayout(this);
        root.setLayoutParams(new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        root.setBackgroundColor(Color.parseColor("#F1F5F9"));

        webView = new WebView(this);
        webView.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        root.addView(webView);
        setContentView(root);

        WebSettings ws = webView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setDatabaseEnabled(true);
        ws.setAllowFileAccess(true);
        ws.setAllowContentAccess(true);
        ws.setMediaPlaybackRequiresUserGesture(false);
        ws.setTextZoom(100);
        ws.setUseWideViewPort(true);
        ws.setLoadWithOverviewMode(false);
        ws.setJavaScriptCanOpenWindowsAutomatically(false);
        ws.setSupportMultipleWindows(false);
        ws.setCacheMode(WebSettings.LOAD_DEFAULT);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            ws.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        }

        webView.setBackgroundColor(Color.parseColor("#F1F5F9"));
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.setWebContentsDebuggingEnabled(true);

        webView.addJavascriptInterface(new Bridge(), "AndroidApp");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String host = uri.getHost();
                if (host != null && (host.equals("127.0.0.1") || host.equals("localhost"))) {
                    return false;
                }
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception ignored) {
                }
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                pageLoaded = true;
                // 页面加载完成后，把已导入但尚未通知前端的书籍事件推过去
                pushPendingImports();
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> filePathCallback,
                                             FileChooserParams fileChooserParams) {
                if (pendingFileCallback != null) {
                    pendingFileCallback.onReceiveValue(null);
                }
                pendingFileCallback = filePathCallback;
                try {
                    Intent intent = fileChooserParams.createIntent();
                    if (fileChooserParams.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) {
                        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                    }
                    startActivityForResult(intent, REQ_FILE_CHOOSER);
                    return true;
                } catch (Exception e) {
                    pendingFileCallback = null;
                    return false;
                }
            }

            @Override
            public boolean onConsoleMessage(ConsoleMessage cm) {
                Log.d(TAG, "[js] " + cm.message() + " (" + cm.sourceId() + ":" + cm.lineNumber() + ")");
                return true;
            }
        });

        webView.loadUrl(server.getBaseUrl() + "/index.html");

        handleExternalIntent(getIntent());
    }

    /** 处理「用 MarginNote 打开 PDF」之类的系统分享/打开请求：导入书架并通知前端打开 */
    private void handleExternalIntent(Intent intent) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) return;
        final Uri uri = intent.getData();
        if (uri == null) return;
        handleImportUris(Collections.singletonList(uri), "", true);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleExternalIntent(intent);
    }

    // ------------------------------------------------------------------ 导入 / 通知前端

    private void startPdfPicker(String folderId) {
        pendingImportFolderId = folderId == null ? "" : folderId;
        try {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("application/pdf");
            intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"application/pdf"});
            intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivityForResult(intent, REQ_PICK_PDFS);
        } catch (Exception e) {
            pendingImportFolderId = "";
            toast("无法打开系统文件选择器");
        }
    }

    private static List<Uri> collectUris(Intent data) {
        List<Uri> list = new ArrayList<>();
        if (data == null) return list;
        ClipData clip = data.getClipData();
        if (clip != null && clip.getItemCount() > 0) {
            for (int i = 0; i < clip.getItemCount(); i++) {
                Uri u = clip.getItemAt(i).getUri();
                if (u != null) list.add(u);
            }
        }
        if (list.isEmpty() && data.getData() != null) list.add(data.getData());
        return list;
    }

    private void handleImportUris(final List<Uri> uris, final String folderId, final boolean dedupe) {
        if (uris == null || uris.isEmpty()) return;
        toast(uris.size() == 1 ? "正在导入到书架…" : "正在导入 " + uris.size() + " 个文件…");
        io.execute(() -> {
            List<JSONObject> books = new ArrayList<>();
            StringBuilder errs = new StringBuilder();
            for (Uri u : uris) {
                try {
                    // 只登记引用不复制文件：申请持久化读权限，重启后仍可访问原 PDF
                    try {
                        getContentResolver().takePersistableUriPermission(u, Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    } catch (Exception ignored) {
                        // 部分来源（如临时分享/打开方式）不支持持久化授权，本次会话内仍可读取
                    }
                    String name = queryDisplayName(u);
                    books.add(library.importUri(getApplicationContext(), u, name));
                } catch (Throwable t) {
                    if (errs.length() > 0) errs.append("；");
                    errs.append(t.getMessage() == null ? "读取失败" : t.getMessage());
                    Log.w(TAG, "import pdf: " + t);
                }
            }
            if (books.isEmpty()) {
                toast("导入失败：" + errs);
                return;
            }
            if (errs.length() > 0) toast("部分文件导入失败：" + errs);
            enqueueImport(books, folderId, books.size() == 1, dedupe);
        });
    }

    private void enqueueImport(List<JSONObject> books, String folderId, boolean open, boolean dedupe) {
        try {
            JSONObject ev = new JSONObject();
            synchronized (pendingImports) {
                ev.put("seq", ++importSeq);
            }
            ev.put("folderId", folderId == null ? "" : folderId);
            ev.put("books", new JSONArray(books));
            ev.put("open", open);
            ev.put("dedupe", dedupe);
            synchronized (pendingImports) {
                pendingImports.add(ev.toString());
            }
            runOnUiThread(this::pushPendingImports);
        } catch (Exception e) {
            Log.w(TAG, "enqueue import: " + e.getMessage());
        }
    }

    /** 读取所有尚未确认的导入事件（不删除，前端处理完后调用 ackPendingImports 确认） */
    private String peekPendingImports() {
        synchronized (pendingImports) {
            if (pendingImports.isEmpty()) return "";
            StringBuilder sb = new StringBuilder("[");
            for (int i = 0; i < pendingImports.size(); i++) {
                if (i > 0) sb.append(',');
                sb.append(pendingImports.get(i));
            }
            sb.append(']');
            return sb.toString();
        }
    }

    private void ackPendingImports(int seq) {
        synchronized (pendingImports) {
            List<String> keep = new ArrayList<>();
            for (String ev : pendingImports) {
                try {
                    if (new JSONObject(ev).optInt("seq", 0) > seq) keep.add(ev);
                } catch (Exception ignored) {
                }
            }
            pendingImports.clear();
            pendingImports.addAll(keep);
        }
    }

    private void pushPendingImports() {
        if (!pageLoaded || webView == null) return;
        final String payload = peekPendingImports();
        if (payload.isEmpty()) return;
        webView.evaluateJavascript(
                "window.__native && window.__native.onBooksImported && window.__native.onBooksImported(" + payload + ")",
                null);
    }

    // ------------------------------------------------------------------ 图片选择与压缩

    private void startImagePicker(String requestId) {
        pendingImageRequestId = requestId == null ? "" : requestId;
        try {
            Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("image/*");
            intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            startActivityForResult(intent, REQ_PICK_IMAGES);
        } catch (Exception e) {
            String rid = pendingImageRequestId;
            pendingImageRequestId = "";
            notifyImagesPicked(rid, null, 0, "无法打开图片选择器");
        }
    }

    private void handlePickedImages(final String requestId, final List<Uri> uris) {
        if (uris == null || uris.isEmpty()) {
            notifyImagesPicked(requestId, null, 0, "未选择图片");
            return;
        }
        io.execute(() -> {
            List<String> images = new ArrayList<>();
            int failed = 0;
            String lastErr = null;
            for (Uri u : uris) {
                if (images.size() >= MAX_PICK_IMAGES) break;
                try {
                    images.add(decodeImageToDataUrl(u, IMAGE_MAX_SIDE, IMAGE_QUALITY));
                } catch (Throwable t) {
                    failed++;
                    lastErr = (t.getMessage() == null || t.getMessage().isEmpty()) ? "图片解码失败" : t.getMessage();
                    Log.w(TAG, "pick image: " + t);
                }
            }
            String error = images.isEmpty() ? (lastErr != null ? lastErr : "图片解码失败") : null;
            notifyImagesPicked(requestId, images, failed, error);
        });
    }

    private void notifyImagesPicked(String requestId, List<String> images, int failed, String error) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("requestId", requestId == null ? "" : requestId);
            if (images != null) obj.put("images", new JSONArray(images));
            obj.put("failed", failed);
            if (error != null) obj.put("error", error);
            final String js = "window.__native && window.__native.onImagesPicked && window.__native.onImagesPicked(" + obj + ")";
            runOnUiThread(() -> {
                if (webView != null) webView.evaluateJavascript(js, null);
            });
        } catch (Exception e) {
            Log.w(TAG, "notify images: " + e.getMessage());
        }
    }

    /** 用系统解码器读取图片（支持 JPEG/PNG/WebP/HEIF），按 EXIF 纠正方向、限制最长边并压成 JPEG data URL。 */
    private String decodeImageToDataUrl(Uri uri, int maxSide, int quality) throws IOException {
        ContentResolver cr = getContentResolver();
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        try (InputStream is = cr.openInputStream(uri)) {
            if (is == null) throw new IOException("无法读取图片");
            BitmapFactory.decodeStream(is, null, bounds);
        }
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) throw new IOException("不是有效的图片");
        int sample = 1;
        while (Math.max(bounds.outWidth / sample, bounds.outHeight / sample) > maxSide * 2) sample *= 2;

        BitmapFactory.Options opts = new BitmapFactory.Options();
        opts.inSampleSize = sample;
        opts.inPreferredConfig = Bitmap.Config.ARGB_8888;
        Bitmap decoded;
        try (InputStream is = cr.openInputStream(uri)) {
            if (is == null) throw new IOException("无法读取图片");
            decoded = BitmapFactory.decodeStream(is, null, opts);
        }
        if (decoded == null) throw new IOException("图片解码失败");

        int orientation = ExifInterface.ORIENTATION_NORMAL;
        try (InputStream is = cr.openInputStream(uri)) {
            if (is != null) {
                orientation = new ExifInterface(is).getAttributeInt(
                        ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL);
            }
        } catch (Exception ignored) {
        }

        Matrix m = new Matrix();
        switch (orientation) {
            case ExifInterface.ORIENTATION_ROTATE_90: m.postRotate(90); break;
            case ExifInterface.ORIENTATION_ROTATE_180: m.postRotate(180); break;
            case ExifInterface.ORIENTATION_ROTATE_270: m.postRotate(270); break;
            case ExifInterface.ORIENTATION_FLIP_HORIZONTAL: m.postScale(-1f, 1f); break;
            case ExifInterface.ORIENTATION_FLIP_VERTICAL: m.postScale(1f, -1f); break;
            case ExifInterface.ORIENTATION_TRANSPOSE: m.postRotate(90); m.postScale(-1f, 1f); break;
            case ExifInterface.ORIENTATION_TRANSVERSE: m.postRotate(270); m.postScale(-1f, 1f); break;
            default: break;
        }
        float scale = Math.min(1f, (float) maxSide / Math.max(decoded.getWidth(), decoded.getHeight()));
        if (scale < 1f) m.postScale(scale, scale);

        Bitmap rotated = Bitmap.createBitmap(decoded, 0, 0, decoded.getWidth(), decoded.getHeight(), m, true);
        if (rotated != decoded) decoded.recycle();

        Bitmap flat = Bitmap.createBitmap(rotated.getWidth(), rotated.getHeight(), Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(flat);
        canvas.drawColor(Color.WHITE);
        canvas.drawBitmap(rotated, 0, 0, null);
        if (flat != rotated) rotated.recycle();

        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        flat.compress(Bitmap.CompressFormat.JPEG, quality, bos);
        flat.recycle();
        return "data:image/jpeg;base64," + Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
    }

    // ------------------------------------------------------------------ 原生桥

    private final class Bridge {

        @JavascriptInterface
        public boolean isNative() {
            return true;
        }

        @JavascriptInterface
        public String getVersion() {
            return "3.2";
        }

        // ---------- 书架 ----------

        @JavascriptInterface
        public String libraryGet() {
            return library.readLibraryJson();
        }

        @JavascriptInterface
        public boolean librarySave(String json) {
            return library.writeLibraryJson(json);
        }

        @JavascriptInterface
        public void deleteBookFiles(String id) {
            library.deleteBookFiles(id);
        }

        @JavascriptInterface
        public String getBookUrl(String id) {
            if (!LibraryStore.isValidId(id)) return "";
            return server.getBookUrl(id);
        }

        /** 兜底同步落盘（页面隐藏 / 切书时由前端调用） */
        @JavascriptInterface
        public boolean saveBookDataSync(String id, String json) {
            return library.writeData(id, json);
        }

        /** 选择 PDF 并导入书架（可多选）；完成后通过 onBooksImported 回调前端 */
        @JavascriptInterface
        public void importPdfs(String folderId) {
            runOnUiThread(() -> startPdfPicker(folderId));
        }

        /** 旧版兼容：等同于 importPdfs("") */
        @JavascriptInterface
        public void pickPdf() {
            runOnUiThread(() -> startPdfPicker(""));
        }

        @JavascriptInterface
        public String takePendingImports() {
            return peekPendingImports();
        }

        @JavascriptInterface
        public void ackPendingImports(int seq) {
            ackPendingImports(seq);
        }

        // ---------- 图片选择（脑图/卡片插图） ----------

        @JavascriptInterface
        public void pickImages(String requestId) {
            runOnUiThread(() -> startImagePicker(requestId));
        }

        // ---------- 导出 / 提示 ----------

        /** 前端导出的 HTML / JSON / PDF 通过 base64 传回来，保存到系统「下载/MarginNote」 */
        @JavascriptInterface
        public String saveFile(String name, String base64, String mime) {
            try {
                String safeName = sanitizeFileName(name);
                byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
                String savedTo;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentValues cv = new ContentValues();
                    cv.put(MediaStore.Downloads.DISPLAY_NAME, safeName);
                    cv.put(MediaStore.Downloads.MIME_TYPE, mime == null ? "application/octet-stream" : mime);
                    cv.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/MarginNote");
                    cv.put(MediaStore.Downloads.IS_PENDING, 1);
                    Uri item = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                    if (item == null) throw new IllegalStateException("无法创建下载项");
                    try (OutputStream os = getContentResolver().openOutputStream(item)) {
                        if (os == null) throw new IllegalStateException("输出流为空");
                        os.write(bytes);
                    }
                    ContentValues done = new ContentValues();
                    done.put(MediaStore.Downloads.IS_PENDING, 0);
                    getContentResolver().update(item, done, null, null);
                    savedTo = "下载/MarginNote/" + safeName;
                } else {
                    File dir = new File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "MarginNote");
                    if (!dir.exists()) dir.mkdirs();
                    File f = new File(dir, safeName);
                    try (FileOutputStream fos = new FileOutputStream(f)) {
                        fos.write(bytes);
                    }
                    savedTo = f.getAbsolutePath();
                }
                final String msg = "已保存：" + savedTo;
                runOnUiThread(() -> Toast.makeText(MainActivity.this, msg, Toast.LENGTH_LONG).show());
                return savedTo;
            } catch (Exception e) {
                Log.e(TAG, "saveFile", e);
                final String msg = "保存失败：" + e.getMessage();
                runOnUiThread(() -> Toast.makeText(MainActivity.this, msg, Toast.LENGTH_LONG).show());
                return "";
            }
        }

        /** 截图 OCR 后的文字翻译：按「翻译服务」设置分流（google / microsoft / baidu / youdao / deepl / deeplx / ai）。 */
        @JavascriptInterface
        public String translateText(String q, String sl, String tl) {
            String engine = savedTranslateEngine();
            if ("microsoft".equals(engine)) return microsoftTranslateText(q, sl, tl);
            if ("baidu".equals(engine)) return baiduTranslateText(q, sl, tl);
            if ("youdao".equals(engine)) return youdaoTranslateText(q, sl, tl);
            if ("deepl".equals(engine)) return deeplTranslateText(q, sl, tl);
            if ("deeplx".equals(engine)) return deeplxTranslateText(q, sl, tl);
            if ("ai".equals(engine)) return aiTranslateText(q, sl, tl);
            return googleTranslateText(q, sl, tl);
        }

        private String googleTranslateText(String q, String sl, String tl) {
            HttpURLConnection conn = null;
            try {
                if (q == null || q.trim().isEmpty()) throw new IllegalStateException("没有可翻译的文字");
                if (sl == null || sl.isEmpty()) sl = "auto";
                if (tl == null || tl.isEmpty()) tl = "zh-CN";
                StringBuilder translated = new StringBuilder();
                String detected = "";
                for (String chunk : splitTranslateText(q.trim(), 1400)) {
                    String endpoint = "https://translate.googleapis.com/translate_a/single?client=gtx&sl="
                            + URLEncoder.encode(sl, "UTF-8") + "&tl=" + URLEncoder.encode(tl, "UTF-8")
                            + "&dt=t&q=" + URLEncoder.encode(chunk, "UTF-8");
                    conn = openTranslateConnection(endpoint);
                    conn.setRequestMethod("GET");
                    conn.setRequestProperty("User-Agent", "Mozilla/5.0");
                    int code = conn.getResponseCode();
                    URL finalUrl = conn.getURL();
                    if (finalUrl != null && finalUrl.getPath() != null && finalUrl.getPath().contains("/sorry/")) {
                        throw new IllegalStateException("谷歌翻译暂不可用（网络受限或被限流），请检查网络或稍后重试");
                    }
                    if (code != 200) throw new IllegalStateException("谷歌翻译返回 HTTP " + code);
                    String body = readUtf8(conn.getInputStream());
                    JSONArray raw = new JSONArray(body);
                    JSONArray segs = raw.optJSONArray(0);
                    if (segs != null) {
                        for (int i = 0; i < segs.length(); i++) {
                            JSONArray seg = segs.optJSONArray(i);
                            if (seg != null) translated.append(seg.optString(0, ""));
                        }
                    }
                    if (detected.isEmpty()) detected = raw.optString(2, "");
                    conn.disconnect();
                    conn = null;
                }
                if (translated.toString().trim().isEmpty()) {
                    throw new IllegalStateException("谷歌翻译未返回译文");
                }
                JSONObject res = new JSONObject();
                res.put("ok", true);
                res.put("text", translated.toString());
                res.put("detected", detected);
                return res.toString();
            } catch (Exception e) {
                Log.w(TAG, "translateText: " + e.getMessage());
                try {
                    JSONObject res = new JSONObject();
                    res.put("ok", false);
                    res.put("error", "谷歌翻译暂不可用（需联网）：" + (e.getMessage() == null ? "请求失败" : e.getMessage()));
                    return res.toString();
                } catch (Exception ignored) {
                    return "{\"ok\":false,\"error\":\"谷歌翻译暂不可用\"}";
                }
            } finally {
                if (conn != null) conn.disconnect();
            }
        }

        private String translateOk(String text, String detected, String engine) throws Exception {
            if (text == null || text.trim().isEmpty()) throw new IllegalStateException("翻译引擎未返回译文");
            JSONObject res = new JSONObject();
            res.put("ok", true);
            res.put("text", text);
            res.put("detected", detected == null ? "" : detected);
            res.put("engine", engine);
            return res.toString();
        }

        private String translateErr(Exception e) {
            try {
                JSONObject res = new JSONObject();
                res.put("ok", false);
                res.put("error", e.getMessage() == null ? "翻译请求失败" : e.getMessage());
                return res.toString();
            } catch (Exception ignored) {
                return "{\"ok\":false,\"error\":\"翻译请求失败\"}";
            }
        }

        /** 百度通用文本翻译（MD5 签名，直连国内接口，不走代理设置）。 */
        private String baiduTranslateText(String q, String sl, String tl) {
            try {
                if (q == null || q.trim().isEmpty()) throw new IllegalStateException("没有可翻译的文字");
                String appid = prefStr("translate_baidu_appid");
                String secret = prefStr("translate_baidu_secret");
                if (appid.isEmpty() || secret.isEmpty()) {
                    throw new IllegalStateException("尚未填写百度翻译 APP ID / 密钥，请点右上角「⋯ → 翻译服务设置」填写");
                }
                if (sl == null || sl.isEmpty()) sl = "auto";
                if (tl == null || tl.isEmpty()) tl = "zh-CN";
                String from = "auto".equalsIgnoreCase(sl) ? "auto" : baiduLang(sl);
                String to = baiduLang(tl);
                if ("auto".equals(to)) to = "zh";
                StringBuilder out = new StringBuilder();
                String detected = "";
                java.util.List<String> chunks = splitTranslateText(q.trim(), 1200);
                for (int i = 0; i < chunks.size(); i++) {
                    if (i > 0) Thread.sleep(550);
                    String chunk = chunks.get(i);
                    String salt = String.valueOf(System.nanoTime());
                    java.util.LinkedHashMap<String, String> form = new java.util.LinkedHashMap<>();
                    form.put("q", chunk);
                    form.put("from", from);
                    form.put("to", to);
                    form.put("appid", appid);
                    form.put("salt", salt);
                    form.put("sign", md5Hex(appid + chunk + salt + secret));
                    JSONObject resp = new JSONObject(httpPostForm(BAIDU_TRANSLATE_URL, form));
                    String code = resp.optString("error_code", "");
                    if (!code.isEmpty() && !"0".equals(code) && !"52000".equals(code)) {
                        throw new IllegalStateException(baiduErrorText(code) + "（错误码 " + code + "）");
                    }
                    JSONArray arr = resp.optJSONArray("trans_result");
                    if (arr == null || arr.length() == 0) throw new IllegalStateException("百度翻译未返回译文");
                    if (out.length() > 0) out.append('\n');
                    for (int j = 0; j < arr.length(); j++) {
                        JSONObject item = arr.optJSONObject(j);
                        if (item == null) continue;
                        if (j > 0) out.append('\n');
                        out.append(item.optString("dst", ""));
                    }
                    if (detected.isEmpty()) detected = resp.optString("from", "");
                }
                return translateOk(out.toString(), detected, "baidu");
            } catch (Exception e) {
                Log.w(TAG, "baiduTranslate: " + e.getMessage());
                return translateErr(e);
            }
        }

        /** 有道智云文本翻译（v3 sha256 签名，直连国内接口，不走代理设置）。 */
        private String youdaoTranslateText(String q, String sl, String tl) {
            try {
                if (q == null || q.trim().isEmpty()) throw new IllegalStateException("没有可翻译的文字");
                String appKey = prefStr("translate_youdao_appid");
                String appSecret = prefStr("translate_youdao_secret");
                if (appKey.isEmpty() || appSecret.isEmpty()) {
                    throw new IllegalStateException("尚未填写有道应用 ID / 应用密钥，请点右上角「⋯ → 翻译服务设置」填写");
                }
                if (sl == null || sl.isEmpty()) sl = "auto";
                if (tl == null || tl.isEmpty()) tl = "zh-CN";
                String from = "auto".equalsIgnoreCase(sl) ? "auto" : youdaoLang(sl);
                String to = youdaoLang(tl);
                if ("auto".equals(to)) to = "zh-CHS";
                StringBuilder out = new StringBuilder();
                String detected = "";
                java.util.List<String> chunks = splitTranslateText(q.trim(), 1200);
                for (int i = 0; i < chunks.size(); i++) {
                    if (i > 0) Thread.sleep(350);
                    String chunk = chunks.get(i);
                    String salt = String.valueOf(System.nanoTime());
                    String curtime = String.valueOf(System.currentTimeMillis() / 1000L);
                    java.util.LinkedHashMap<String, String> form = new java.util.LinkedHashMap<>();
                    form.put("q", chunk);
                    form.put("from", from);
                    form.put("to", to);
                    form.put("appKey", appKey);
                    form.put("salt", salt);
                    form.put("sign", sha256Hex(appKey + youdaoTruncate(chunk) + salt + curtime + appSecret));
                    form.put("signType", "v3");
                    form.put("curtime", curtime);
                    JSONObject resp = new JSONObject(httpPostForm(YOUDAO_TRANSLATE_URL, form));
                    String code = resp.optString("errorCode", "");
                    if (!code.isEmpty() && !"0".equals(code)) {
                        throw new IllegalStateException(youdaoErrorText(code) + "（错误码 " + code + "）");
                    }
                    JSONArray arr = resp.optJSONArray("translation");
                    if (arr == null || arr.length() == 0) throw new IllegalStateException("有道翻译未返回译文");
                    if (out.length() > 0) out.append('\n');
                    for (int j = 0; j < arr.length(); j++) {
                        if (j > 0) out.append('\n');
                        out.append(arr.optString(j, ""));
                    }
                    if (detected.isEmpty()) detected = resp.optString("l", "");
                }
                return translateOk(out.toString(), detected, "youdao");
            } catch (Exception e) {
                Log.w(TAG, "youdaoTranslate: " + e.getMessage());
                return translateErr(e);
            }
        }

        /** 微软 Edge 免费翻译（无需 API Key，POST 裸 JSON 字符串数组）。 */
        private String microsoftTranslateText(String q, String sl, String tl) {
            try {
                if (q == null || q.trim().isEmpty()) throw new IllegalStateException("没有可翻译的文字");
                if (sl == null || sl.isEmpty()) sl = "auto";
                if (tl == null || tl.isEmpty()) tl = "zh-CN";
                String from = "auto".equalsIgnoreCase(sl) ? "" : microsoftLang(sl);
                String to = microsoftLang(tl);
                if ("auto".equalsIgnoreCase(to) || to.isEmpty()) to = "zh-Hans";
                StringBuilder out = new StringBuilder();
                String detected = "";
                for (String chunk : splitTranslateText(q.trim(), 1400)) {
                    String endpoint = MICROSOFT_TRANSLATE_URL + "?from=" + URLEncoder.encode(from, "UTF-8")
                            + "&to=" + URLEncoder.encode(to, "UTF-8") + "&isEnterpriseClient=false";
                    JSONArray payload = new JSONArray();
                    payload.put(chunk);
                    String body = httpPostJson(endpoint, payload.toString(), Collections.<String, String>emptyMap(), 22000);
                    JSONArray resp = new JSONArray(body);
                    JSONObject item = resp.optJSONObject(0);
                    if (item == null) throw new IllegalStateException("微软翻译未返回译文");
                    JSONArray arr = item.optJSONArray("translations");
                    String text = arr != null && arr.optJSONObject(0) != null ? arr.optJSONObject(0).optString("text", "") : "";
                    if (text.isEmpty()) throw new IllegalStateException("微软翻译未返回译文");
                    if (out.length() > 0) out.append('\n');
                    out.append(htmlUnescape(text));
                    JSONObject dl = item.optJSONObject("detectedLanguage");
                    if (detected.isEmpty() && dl != null) detected = dl.optString("language", "");
                }
                return translateOk(out.toString(), detected, "microsoft");
            } catch (Exception e) {
                Log.w(TAG, "microsoftTranslate: " + e.getMessage());
                return translateErr(e);
            }
        }

        /** DeepL 官方 API（Free Key 以 :fx 结尾走 api-free.deepl.com，否则 api.deepl.com）。 */
        private String deeplTranslateText(String q, String sl, String tl) {
            try {
                if (q == null || q.trim().isEmpty()) throw new IllegalStateException("没有可翻译的文字");
                String key = prefStr("translate_deepl_key");
                if (key.isEmpty()) throw new IllegalStateException("尚未填写 DeepL API Key，请点右上角「⋯ → 翻译服务设置」填写");
                if (sl == null || sl.isEmpty()) sl = "auto";
                if (tl == null || tl.isEmpty()) tl = "zh-CN";
                String endpoint = key.endsWith(":fx") ? DEEPL_FREE_TRANSLATE_URL : DEEPL_PRO_TRANSLATE_URL;
                String from = "auto".equalsIgnoreCase(sl) ? "" : deeplLang(sl, false);
                String to = deeplLang(tl, true);
                if ("auto".equalsIgnoreCase(to) || to.isEmpty()) to = "ZH-HANS";
                StringBuilder out = new StringBuilder();
                String detected = "";
                java.util.Map<String, String> headers = new java.util.LinkedHashMap<>();
                headers.put("Authorization", "DeepL-Auth-Key " + key);
                for (String chunk : splitTranslateText(q.trim(), 1200)) {
                    JSONObject payload = new JSONObject();
                    JSONArray texts = new JSONArray();
                    texts.put(chunk);
                    payload.put("text", texts);
                    if (!from.isEmpty()) payload.put("source_lang", from);
                    payload.put("target_lang", to);
                    String body = httpPostJson(endpoint, payload.toString(), headers, 22000);
                    JSONObject resp = new JSONObject(body);
                    JSONArray arr = resp.optJSONArray("translations");
                    String text = arr != null && arr.optJSONObject(0) != null ? arr.optJSONObject(0).optString("text", "") : "";
                    if (text.isEmpty()) throw new IllegalStateException("DeepL 未返回译文");
                    if (out.length() > 0) out.append('\n');
                    out.append(text);
                    if (detected.isEmpty() && arr != null && arr.optJSONObject(0) != null) {
                        detected = arr.optJSONObject(0).optString("detected_source_language", "");
                    }
                }
                return translateOk(out.toString(), detected, "deepl");
            } catch (Exception e) {
                Log.w(TAG, "deeplTranslate: " + e.getMessage());
                return translateErr(e);
            }
        }

        /** DeepLX（自建或公共 DeepLX 服务，地址可含 {{apiKey}} 占位符）。 */
        private String deeplxTranslateText(String q, String sl, String tl) {
            try {
                if (q == null || q.trim().isEmpty()) throw new IllegalStateException("没有可翻译的文字");
                String endpoint = prefStr("translate_deeplx_url");
                if (endpoint.isEmpty()) throw new IllegalStateException("尚未填写 DeepLX 接口地址，请点右上角「⋯ → 翻译服务设置」填写");
                if (endpoint.contains("{{apiKey}}")) {
                    String key = prefStr("translate_deeplx_key");
                    if (key.isEmpty()) throw new IllegalStateException("DeepLX 地址包含 {{apiKey}} 占位符，请填写访问密钥");
                    endpoint = endpoint.replace("{{apiKey}}", key);
                }
                if (sl == null || sl.isEmpty()) sl = "auto";
                if (tl == null || tl.isEmpty()) tl = "zh-CN";
                String from = "auto".equalsIgnoreCase(sl) ? "auto" : deeplxLang(sl);
                String to = deeplxLang(tl);
                if ("auto".equalsIgnoreCase(to) || to.isEmpty()) to = "ZH";
                StringBuilder out = new StringBuilder();
                for (String chunk : splitTranslateText(q.trim(), 1200)) {
                    JSONObject payload = new JSONObject();
                    payload.put("text", chunk);
                    payload.put("source_lang", from);
                    payload.put("target_lang", to);
                    String body = httpPostJson(endpoint, payload.toString(), Collections.<String, String>emptyMap(), 22000);
                    JSONObject resp = new JSONObject(body);
                    String err = resp.optString("message", "");
                    int code = resp.optInt("code", 200);
                    if (code != 200) throw new IllegalStateException(err.isEmpty() ? ("DeepLX 返回错误码 " + code) : err);
                    String text = resp.optString("data", "");
                    if (text.isEmpty()) throw new IllegalStateException("DeepLX 未返回译文");
                    if (out.length() > 0) out.append('\n');
                    out.append(text);
                }
                return translateOk(out.toString(), "", "deeplx");
            } catch (Exception e) {
                Log.w(TAG, "deeplxTranslate: " + e.getMessage());
                return translateErr(e);
            }
        }

        /** AI 大模型翻译（OpenAI 兼容 /chat/completions，覆盖 OpenAI/DeepSeek/Gemini/Claude/硅基流动/Ollama 等）。 */
        private String aiTranslateText(String q, String sl, String tl) {
            try {
                if (q == null || q.trim().isEmpty()) throw new IllegalStateException("没有可翻译的文字");
                String base = prefStr("translate_ai_base_url");
                String model = prefStr("translate_ai_model");
                String key = prefStr("translate_ai_key");
                if (base.isEmpty()) throw new IllegalStateException("尚未填写 AI 接口地址（Base URL），请点右上角「⋯ → 翻译服务设置」填写");
                if (model.isEmpty()) throw new IllegalStateException("尚未填写 AI 模型名，请点右上角「⋯ → 翻译服务设置」填写");
                if (tl == null || tl.isEmpty()) tl = "zh-CN";
                String endpoint = aiChatCompletionsUrl(base);
                String targetName = aiTargetName(tl);
                java.util.Map<String, String> headers = new java.util.LinkedHashMap<>();
                if (!key.isEmpty()) headers.put("Authorization", "Bearer " + key);
                StringBuilder out = new StringBuilder();
                for (String chunk : splitTranslateText(q.trim(), 3000)) {
                    JSONArray messages = new JSONArray();
                    JSONObject sys = new JSONObject();
                    sys.put("role", "system");
                    sys.put("content", "You are a professional translator. Translate the user's text into " + targetName
                            + ". Keep the meaning accurate and natural, preserve line breaks, numbers, punctuation and formatting. Output only the translation, with no explanation or extra text.");
                    messages.put(sys);
                    JSONObject usr = new JSONObject();
                    usr.put("role", "user");
                    usr.put("content", chunk);
                    messages.put(usr);
                    JSONObject payload = new JSONObject();
                    payload.put("model", model);
                    payload.put("messages", messages);
                    payload.put("temperature", 0.2);
                    payload.put("stream", false);
                    String body = httpPostJson(endpoint, payload.toString(), headers, 90000);
                    JSONObject resp = new JSONObject(body);
                    JSONArray choices = resp.optJSONArray("choices");
                    if (choices == null || choices.length() == 0) {
                        String msg = extractApiError(body);
                        throw new IllegalStateException(msg.isEmpty() ? "AI 翻译未返回结果" : msg);
                    }
                    JSONObject msg0 = choices.optJSONObject(0) != null ? choices.optJSONObject(0).optJSONObject("message") : null;
                    String text = msg0 != null ? msg0.optString("content", "").trim() : "";
                    if (text.isEmpty()) throw new IllegalStateException("AI 翻译未返回译文");
                    if (out.length() > 0) out.append('\n');
                    out.append(text);
                }
                return translateOk(out.toString(), "", "ai");
            } catch (Exception e) {
                Log.w(TAG, "aiTranslate: " + e.getMessage());
                return translateErr(e);
            }
        }

        private String httpPostJson(String urlStr, String jsonBody, java.util.Map<String, String> headers, int readTimeoutMs) throws IOException {
            HttpURLConnection c = null;
            try {
                c = openTranslateConnection(urlStr);
                c.setRequestMethod("POST");
                c.setDoOutput(true);
                c.setReadTimeout(readTimeoutMs);
                c.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
                c.setRequestProperty("Accept", "application/json");
                c.setRequestProperty("User-Agent", "MarginNote/3.2");
                if (headers != null) {
                    for (java.util.Map.Entry<String, String> en : headers.entrySet()) {
                        c.setRequestProperty(en.getKey(), en.getValue());
                    }
                }
                byte[] data = jsonBody.getBytes(java.nio.charset.StandardCharsets.UTF_8);
                OutputStream os = c.getOutputStream();
                os.write(data);
                os.close();
                int code = c.getResponseCode();
                InputStream is = (code >= 200 && code < 300) ? c.getInputStream() : c.getErrorStream();
                String text = is == null ? "" : readUtf8(is);
                if (code < 200 || code >= 300) {
                    String msg = extractApiError(text);
                    throw new IOException("HTTP " + code + (msg.isEmpty() ? "" : "：" + msg));
                }
                return text;
            } finally {
                if (c != null) c.disconnect();
            }
        }

        private String extractApiError(String body) {
            if (body == null) return "";
            String t = body.trim();
            if (t.isEmpty()) return "";
            try {
                JSONObject j = new JSONObject(t);
                Object err = j.opt("error");
                if (err instanceof JSONObject) {
                    String m = ((JSONObject) err).optString("message", "");
                    if (!m.isEmpty()) return m;
                } else if (err instanceof String && !((String) err).isEmpty()) {
                    return (String) err;
                }
                String[] keys = {"message", "msg", "error_msg", "detail"};
                for (String k : keys) {
                    String v = j.optString(k, "");
                    if (!v.isEmpty()) return v;
                }
            } catch (Exception ignored) {}
            return t.length() > 240 ? t.substring(0, 240) + "…" : t;
        }

        private String aiChatCompletionsUrl(String base) {
            String u = base == null ? "" : base.trim();
            while (u.endsWith("/")) u = u.substring(0, u.length() - 1);
            String low = u.toLowerCase();
            if (low.endsWith("/chat/completions")) return u;
            if (low.endsWith("/openai") || low.matches(".*/v\\d+[a-z0-9]*$")) return u + "/chat/completions";
            return u + "/v1/chat/completions";
        }

        private String aiTargetName(String tl) {
            String c = tl == null ? "" : tl.trim().toLowerCase();
            switch (c) {
                case "":
                case "zh":
                case "zh-cn":
                case "zh-hans":
                    return "Simplified Chinese (简体中文)";
                case "zh-tw":
                case "zh-hk":
                case "zh-hant":
                    return "Traditional Chinese (繁體中文)";
                case "en":
                case "en-us":
                case "en-gb":
                    return "English";
                case "ja":
                case "jp":
                    return "Japanese (日本語)";
                case "ko":
                case "kr":
                    return "Korean (한국어)";
                case "fr":
                    return "French (Français)";
                case "de":
                    return "German (Deutsch)";
                case "es":
                    return "Spanish (Español)";
                case "ru":
                    return "Russian (Русский)";
                default:
                    return tl;
            }
        }

        // ---------- 翻译服务设置（谷歌 / 微软 / 百度 / 有道 / DeepL / DeepLX / AI 大模型） ----------

        private String prefStr(String key) {
            return getSharedPreferences("mn_settings", MODE_PRIVATE).getString(key, "").trim();
        }

        private String savedTranslateEngine() {
            String e = prefStr("translate_engine").toLowerCase();
            if ("microsoft".equals(e) || "baidu".equals(e) || "youdao".equals(e)
                    || "deepl".equals(e) || "deeplx".equals(e) || "ai".equals(e)) return e;
            return "google";
        }

        private JSONObject engineConfigJson() throws Exception {
            JSONObject c = new JSONObject();
            c.put("engine", savedTranslateEngine());
            c.put("baiduAppId", prefStr("translate_baidu_appid"));
            c.put("baiduSecret", prefStr("translate_baidu_secret"));
            c.put("youdaoAppId", prefStr("translate_youdao_appid"));
            c.put("youdaoSecret", prefStr("translate_youdao_secret"));
            c.put("deeplApiKey", prefStr("translate_deepl_key"));
            c.put("deeplxUrl", prefStr("translate_deeplx_url"));
            c.put("deeplxApiKey", prefStr("translate_deeplx_key"));
            c.put("aiBaseUrl", prefStr("translate_ai_base_url"));
            c.put("aiApiKey", prefStr("translate_ai_key"));
            c.put("aiModel", prefStr("translate_ai_model"));
            return c;
        }

        @JavascriptInterface
        public String getTranslateEngineConfig() {
            try {
                JSONObject res = new JSONObject();
                res.put("ok", true);
                res.put("config", engineConfigJson());
                return res.toString();
            } catch (Exception e) {
                return "{\"ok\":false,\"error\":\"读取翻译服务配置失败\"}";
            }
        }

        @JavascriptInterface
        public String setTranslateEngineConfig(String raw) {
            try {
                JSONObject in = new JSONObject(raw == null || raw.isEmpty() ? "{}" : raw);
                String engine = in.optString("engine", "google").trim().toLowerCase();
                if (!"google".equals(engine) && !"microsoft".equals(engine) && !"baidu".equals(engine)
                        && !"youdao".equals(engine) && !"deepl".equals(engine) && !"deeplx".equals(engine)
                        && !"ai".equals(engine)) engine = "google";
                getSharedPreferences("mn_settings", MODE_PRIVATE).edit()
                        .putString("translate_engine", engine)
                        .putString("translate_baidu_appid", in.optString("baiduAppId", "").trim())
                        .putString("translate_baidu_secret", in.optString("baiduSecret", "").trim())
                        .putString("translate_youdao_appid", in.optString("youdaoAppId", "").trim())
                        .putString("translate_youdao_secret", in.optString("youdaoSecret", "").trim())
                        .putString("translate_deepl_key", in.optString("deeplApiKey", "").trim())
                        .putString("translate_deeplx_url", in.optString("deeplxUrl", "").trim())
                        .putString("translate_deeplx_key", in.optString("deeplxApiKey", "").trim())
                        .putString("translate_ai_base_url", in.optString("aiBaseUrl", "").trim())
                        .putString("translate_ai_key", in.optString("aiApiKey", "").trim())
                        .putString("translate_ai_model", in.optString("aiModel", "").trim())
                        .apply();
                JSONObject res = new JSONObject();
                res.put("ok", true);
                res.put("config", engineConfigJson());
                return res.toString();
            } catch (Exception e) {
                return "{\"ok\":false,\"error\":\"保存翻译服务配置失败\"}";
            }
        }

        /** 用已保存的国内引擎试译一句，验证密钥与网络。 */
        @JavascriptInterface
        public String testTranslateEngine() {
            try {
                String engine = savedTranslateEngine();
                String raw;
                if ("microsoft".equals(engine)) raw = microsoftTranslateText("Hello, world!", "auto", "zh-CN");
                else if ("baidu".equals(engine)) raw = baiduTranslateText("Hello, world!", "auto", "zh-CN");
                else if ("youdao".equals(engine)) raw = youdaoTranslateText("Hello, world!", "auto", "zh-CN");
                else if ("deepl".equals(engine)) raw = deeplTranslateText("Hello, world!", "auto", "zh-CN");
                else if ("deeplx".equals(engine)) raw = deeplxTranslateText("Hello, world!", "auto", "zh-CN");
                else if ("ai".equals(engine)) raw = aiTranslateText("Hello, world!", "auto", "zh-CN");
                else raw = googleTranslateText("Hello, world!", "auto", "zh-CN");
                JSONObject j = new JSONObject(raw);
                j.put("engine", engine);
                return j.toString();
            } catch (Exception e) {
                return translateErr(e);
            }
        }

        // ---------- 谷歌翻译代理设置 ----------
        // 国内网络通常无法直连 lens.google.com；填写局域网代理（如 http://192.168.1.10:7890）后即可直传截图。

        private String savedTranslateProxy() {
            SharedPreferences sp = getSharedPreferences("mn_settings", MODE_PRIVATE);
            return sp.getString("translate_proxy", "").trim();
        }

        @JavascriptInterface
        public String getTranslateProxy() {
            try {
                JSONObject res = new JSONObject();
                res.put("ok", true);
                res.put("proxy", savedTranslateProxy());
                return res.toString();
            } catch (Exception e) {
                return "{\"ok\":false,\"error\":\"读取代理设置失败\"}";
            }
        }

        @JavascriptInterface
        public String setTranslateProxy(String raw) {
            String p = raw == null ? "" : raw.trim();
            try {
                if (!p.isEmpty()) {
                    java.net.URI u = java.net.URI.create(p);
                    String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase();
                    if (!scheme.equals("http") && !scheme.equals("https") && !scheme.equals("socks5")) {
                        throw new IllegalArgumentException("仅支持 http / https / socks5 代理");
                    }
                    if (u.getHost() == null || u.getPort() <= 0 || u.getPort() > 65535) {
                        throw new IllegalArgumentException("代理地址需包含主机和端口，例如 http://192.168.1.10:7890");
                    }
                }
                getSharedPreferences("mn_settings", MODE_PRIVATE).edit()
                        .putString("translate_proxy", p).apply();
                JSONObject res = new JSONObject();
                res.put("ok", true);
                res.put("proxy", p);
                return res.toString();
            } catch (Exception e) {
                try {
                    JSONObject res = new JSONObject();
                    res.put("ok", false);
                    res.put("error", e.getMessage() == null ? "代理地址无效" : e.getMessage());
                    return res.toString();
                } catch (Exception ignored) {
                    return "{\"ok\":false,\"error\":\"代理地址无效\"}";
                }
            }
        }

        /** 诊断当前代理下 Google / Lens 是否可达，便于定位 VPN 分流问题。 */
        @JavascriptInterface
        public String testTranslateProxy() {
            try {
                String proxy = savedTranslateProxy();
                JSONObject dns = new JSONObject();
                try {
                    java.net.InetAddress[] addrs = java.net.InetAddress.getAllByName("lens.google.com");
                    StringBuilder sb = new StringBuilder();
                    for (java.net.InetAddress a : addrs) {
                        if (sb.length() > 0) sb.append(", ");
                        sb.append(a.getHostAddress());
                    }
                    dns.put("ok", true);
                    dns.put("address", sb.toString());
                } catch (Exception e) {
                    dns.put("ok", false);
                    dns.put("error", e.getMessage() == null ? "DNS 解析失败" : e.getMessage());
                }
                JSONObject google = probeTranslateUrl("https://www.google.com/");
                JSONObject textAPI = probeTranslateUrl("https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=zh-CN&dt=t&q=Hello");
                JSONObject lens = probeTranslateUrl("https://lens.google.com/v3/upload");
                String hint;
                if (lens.getBoolean("ok")) {
                    hint = "lens.google.com 可连通，可以直接使用截图翻译";
                } else if (textAPI.getBoolean("ok")) {
                    hint = "lens.google.com 不通，但 translate.googleapis.com 可连通：点「备用：本地 OCR + 谷歌文本翻译」仍可完成翻译";
                } else if (google.getBoolean("ok")) {
                    hint = "google.com 可通但 Google 翻译域名不通：请让 translate.googleapis.com 与 lens.google.com 走代理";
                } else if (proxy.isEmpty()) {
                    hint = "Google 均无法连接：建议开启全局 VPN，或在「代理设置」中填写电脑上的局域网代理";
                } else {
                    hint = "Google 均无法连接：代理可能不可用，请检查代理地址或开启全局 VPN";
                }
                JSONObject res = new JSONObject();
                res.put("ok", true);
                res.put("proxy", proxy);
                res.put("dns", dns);
                res.put("google", google);
                res.put("textAPI", textAPI);
                res.put("lens", lens);
                res.put("hint", hint);
                return res.toString();
            } catch (Exception e) {
                try {
                    JSONObject res = new JSONObject();
                    res.put("ok", false);
                    res.put("error", e.getMessage() == null ? "诊断失败" : e.getMessage());
                    return res.toString();
                } catch (Exception ignored) {
                    return "{\"ok\":false,\"error\":\"诊断失败\"}";
                }
            }
        }

        private JSONObject probeTranslateUrl(String urlStr) {
            long start = System.currentTimeMillis();
            HttpURLConnection c = null;
            JSONObject out = new JSONObject();
            try {
                c = openTranslateConnection(urlStr);
                c.setRequestMethod("HEAD");
                int code = c.getResponseCode();
                out.put("ok", true);
                out.put("status", code);
            } catch (Exception e) {
                try {
                    out.put("ok", false);
                    out.put("error", friendlyNetworkError(e));
                } catch (Exception ignored) {}
            } finally {
                if (c != null) c.disconnect();
            }
            try { out.put("ms", System.currentTimeMillis() - start); } catch (Exception ignored) {}
            return out;
        }

        private HttpURLConnection openTranslateConnection(String urlStr) throws IOException {
            URL url = new URL(urlStr);
            String p = savedTranslateProxy();
            Proxy proxy = null;
            if (!p.isEmpty()) {
                if (!p.contains("://")) p = "http://" + p;
                java.net.URI u = java.net.URI.create(p);
                Proxy.Type type = u.getScheme().toLowerCase().startsWith("socks5")
                        ? Proxy.Type.SOCKS : Proxy.Type.HTTP;
                proxy = new Proxy(type, new java.net.InetSocketAddress(u.getHost(), u.getPort()));
                final String user = u.getUserInfo();
                if (user != null && !user.isEmpty() && type == Proxy.Type.HTTP) {
                    final String[] parts = user.split(":", 2);
                    final String pass = parts.length > 1 ? parts[1] : "";
                    Authenticator.setDefault(new Authenticator() {
                        @Override
                        protected PasswordAuthentication getPasswordAuthentication() {
                            return new PasswordAuthentication(parts[0], pass.toCharArray());
                        }
                    });
                }
            }
            HttpURLConnection c = (HttpURLConnection) (proxy == null
                    ? url.openConnection() : url.openConnection(proxy));
            c.setConnectTimeout(10000);
            c.setReadTimeout(18000);
            return c;
        }

        private String friendlyNetworkError(Exception e) {
            String msg = e.getMessage() == null ? "请求失败" : e.getMessage();
            String low = msg.toLowerCase();
            if (e instanceof SocketTimeoutException || low.contains("timeout")) {
                return "无法连接谷歌图片翻译（lens.google.com 超时）。国内网络通常无法直连 Google：请在弹窗「代理设置」中填写代理（如 http://192.168.1.10:7890），或开启全局 VPN 后重试";
            }
            if (low.contains("failed to connect") || low.contains("connection refused")
                    || low.contains("no such host") || low.contains("unreachable")) {
                return "无法建立到谷歌的连接：" + msg + "（请检查代理或 VPN 是否生效）";
            }
            return msg;
        }

        /** 截图直传谷歌翻译（Google Lens 图片翻译），本端不做 OCR。 */
        @JavascriptInterface
        public String translateImage(String imageDataUrl, String tl) {
            HttpURLConnection conn = null;
            try {
                if (imageDataUrl == null || !imageDataUrl.startsWith("data:image/")) {
                    throw new IllegalStateException("截图格式无效");
                }
                int comma = imageDataUrl.indexOf(',');
                if (comma < 0) throw new IllegalStateException("截图格式无效");
                String meta = imageDataUrl.substring(0, comma).toLowerCase();
                String mime = (meta.contains("image/jpeg") || meta.contains("image/jpg")) ? "image/jpeg" : "image/png";
                byte[] img = Base64.decode(imageDataUrl.substring(comma + 1), Base64.DEFAULT);
                if (img.length < 16 || img.length > 8 * 1024 * 1024) {
                    throw new IllegalStateException("截图为空或超过 8MB");
                }
                if (tl == null || tl.isEmpty()) tl = "zh-CN";

                String boundary = "----MarginNoteBoundary" + System.currentTimeMillis();
                ByteArrayOutputStream body = new ByteArrayOutputStream();
                body.write(("--" + boundary + "\r\n"
                        + "Content-Disposition: form-data; name=\"encoded_image\"; filename=\"image.png\"\r\n"
                        + "Content-Type: " + mime + "\r\n\r\n").getBytes("UTF-8"));
                body.write(img);
                body.write(("\r\n--" + boundary + "--\r\n").getBytes("UTF-8"));

                conn = openTranslateConnection("https://lens.google.com/v3/upload");
                conn.setInstanceFollowRedirects(false);
                conn.setRequestMethod("POST");
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "multipart/form-data; boundary=" + boundary);
                conn.setRequestProperty("User-Agent", "Mozilla/5.0");
                conn.setRequestProperty("Referer", "https://lens.google.com/");
                OutputStream os = conn.getOutputStream();
                os.write(body.toByteArray());
                os.close();
                int code = conn.getResponseCode();
                String loc = conn.getHeaderField("Location");
                if (code != 302 && code != 303 && code != 307) {
                    throw new IllegalStateException("谷歌图片上传返回 HTTP " + code + "（需联网）");
                }
                if (loc == null) throw new IllegalStateException("谷歌图片翻译未返回会话地址");
                Uri redirect = Uri.parse(loc);
                String vsrid = redirect.getQueryParameter("vsrid");
                String gsession = redirect.getQueryParameter("gsessionid");
                if (vsrid == null || vsrid.isEmpty() || gsession == null || gsession.isEmpty()) {
                    throw new IllegalStateException("谷歌图片翻译未返回有效会话，请稍后重试");
                }
                conn.disconnect();
                conn = null;

                String resultUrl = "https://lens.google.com/translatedimage?vsrid="
                        + URLEncoder.encode(vsrid, "UTF-8")
                        + "&gsessionid=" + URLEncoder.encode(gsession, "UTF-8")
                        + "&sl=auto&tl=" + URLEncoder.encode(tl, "UTF-8") + "&se=1&ib=1";
                conn = openTranslateConnection(resultUrl);
                conn.setRequestMethod("GET");
                conn.setRequestProperty("User-Agent", "Mozilla/5.0");
                conn.setRequestProperty("Referer", "https://lens.google.com/");
                int rcode = conn.getResponseCode();
                if (rcode != 200) throw new IllegalStateException("谷歌图片翻译返回 HTTP " + rcode);
                String raw = readUtf8(conn.getInputStream());
                if (raw.startsWith(")]}'")) raw = raw.substring(4).trim();
                JSONObject data = new JSONObject(raw);
                String text = firstNonEmpty(data, "translatedTextFull", "translatedText", "translatedTextPlain");
                String source = firstNonEmpty(data, "originalTextFull", "originalText");
                String detected = firstNonEmpty(data, "originalContentLanguage", "sourceLanguage");
                if (text.isEmpty()) {
                    throw new IllegalStateException("谷歌未从截图中识别出可翻译的文字，请框选更清晰的区域");
                }
                JSONObject res = new JSONObject();
                res.put("ok", true);
                res.put("text", text);
                res.put("source", source);
                res.put("detected", detected);
                String translatedImg = normalizeLensImage(firstNonEmpty(data, "imageUrl", "translatedImageUrl"));
                if (!translatedImg.isEmpty()) res.put("translatedImage", translatedImg);
                return res.toString();
            } catch (Exception e) {
                Log.w(TAG, "translateImage: " + e.getMessage());
                try {
                    JSONObject res = new JSONObject();
                    res.put("ok", false);
                    res.put("error", "谷歌图片翻译暂不可用（需联网）：" + friendlyNetworkError(e));
                    return res.toString();
                } catch (Exception ignored) {
                    return "{\"ok\":false,\"error\":\"谷歌图片翻译暂不可用\"}";
                }
            } finally {
                if (conn != null) conn.disconnect();
            }
        }

        private static String firstNonEmpty(JSONObject obj, String... keys) {
            for (String k : keys) {
                String v = obj.optString(k, "");
                if (v != null && !v.trim().isEmpty()) return v.trim();
            }
            return "";
        }

        private static String normalizeLensImage(String s) {
            if (s.isEmpty()) return "";
            if (s.startsWith("data:image/") && s.contains("base64,")) return s;
            try {
                byte[] raw = Base64.decode(s, Base64.DEFAULT);
                String text = new String(raw, "UTF-8");
                int i = text.indexOf("data:image/");
                if (i >= 0) return text.substring(i).trim();
                if (raw.length > 16 && (raw[0] == (byte) 0x89 || (raw[0] == (byte) 0xff && raw[1] == (byte) 0xd8))) {
                    String mime = raw[0] == (byte) 0x89 ? "image/png" : "image/jpeg";
                    return "data:" + mime + ";base64," + Base64.encodeToString(raw, Base64.NO_WRAP);
                }
            } catch (Exception ignored) {}
            return "";
        }

        @JavascriptInterface
        public void toast(String msg) {
            runOnUiThread(() -> Toast.makeText(MainActivity.this, msg, Toast.LENGTH_SHORT).show());
        }

        @JavascriptInterface
        public void shareText(String text) {
            runOnUiThread(() -> {
                Intent i = new Intent(Intent.ACTION_SEND);
                i.setType("text/plain");
                i.putExtra(Intent.EXTRA_TEXT, text);
                startActivity(Intent.createChooser(i, "分享"));
            });
        }
    }

    private void toast(final String msg) {
        runOnUiThread(() -> Toast.makeText(MainActivity.this, msg, Toast.LENGTH_SHORT).show());
    }

    private static String readUtf8(InputStream is) throws IOException {
        StringBuilder sb = new StringBuilder();
        try (InputStreamReader r = new InputStreamReader(is, java.nio.charset.StandardCharsets.UTF_8)) {
            char[] buf = new char[8192];
            int n;
            while ((n = r.read(buf)) != -1) {
                sb.append(buf, 0, n);
                if (sb.length() > 2 * 1024 * 1024) throw new IOException("响应过大");
            }
        }
        return sb.toString();
    }

    private static java.util.List<String> splitTranslateText(String s, int limit) {
        java.util.List<String> out = new java.util.ArrayList<>();
        if (s.length() <= limit) {
            out.add(s);
            return out;
        }
        int pos = 0;
        while (pos < s.length()) {
            int end = Math.min(pos + limit, s.length());
            if (end < s.length() && Character.isHighSurrogate(s.charAt(end - 1))) end--;
            out.add(s.substring(pos, end));
            pos = end;
        }
        return out;
    }

    private static final String BAIDU_TRANSLATE_URL = "https://fanyi-api.baidu.com/api/trans/vip/translate";
    private static final String YOUDAO_TRANSLATE_URL = "https://openapi.youdao.com/api";
    private static final String MICROSOFT_TRANSLATE_URL = "https://edge.microsoft.com/translate/translatetext";
    private static final String DEEPL_FREE_TRANSLATE_URL = "https://api-free.deepl.com/v2/translate";
    private static final String DEEPL_PRO_TRANSLATE_URL = "https://api.deepl.com/v2/translate";

    private static String microsoftLang(String code) {
        String c = code == null ? "" : code.trim().toLowerCase();
        switch (c) {
            case "":
            case "auto":
                return "auto";
            case "zh-cn":
            case "zh-hans":
            case "zh":
                return "zh-Hans";
            case "zh-tw":
            case "zh-hk":
            case "zh-hant":
                return "zh-Hant";
            case "en":
            case "en-us":
            case "en-gb":
                return "en";
            case "ja":
            case "jp":
                return "ja";
            case "ko":
            case "kr":
                return "ko";
            case "fr":
                return "fr";
            case "de":
                return "de";
            case "es":
                return "es";
            case "ru":
                return "ru";
            default:
                return code;
        }
    }

    private static String deeplLang(String code, boolean target) {
        String c = code == null ? "" : code.trim().toLowerCase();
        switch (c) {
            case "":
            case "auto":
                return "auto";
            case "zh-cn":
            case "zh-hans":
            case "zh":
                return target ? "ZH-HANS" : "ZH";
            case "zh-tw":
            case "zh-hk":
            case "zh-hant":
                return target ? "ZH-HANT" : "ZH";
            case "en":
            case "en-us":
            case "en-gb":
                return "EN";
            case "ja":
            case "jp":
                return "JA";
            case "ko":
            case "kr":
                return "KO";
            case "fr":
                return "FR";
            case "de":
                return "DE";
            case "es":
                return "ES";
            case "ru":
                return "RU";
            default:
                return c.toUpperCase();
        }
    }

    private static String deeplxLang(String code) {
        String c = code == null ? "" : code.trim().toLowerCase();
        switch (c) {
            case "":
            case "auto":
                return "auto";
            case "zh-cn":
            case "zh-hans":
            case "zh":
                return "ZH";
            case "zh-tw":
            case "zh-hk":
            case "zh-hant":
                return "ZH-HANT";
            case "en":
            case "en-us":
            case "en-gb":
                return "EN";
            case "ja":
            case "jp":
                return "JA";
            case "ko":
            case "kr":
                return "KO";
            case "fr":
                return "FR";
            case "de":
                return "DE";
            case "es":
                return "ES";
            case "ru":
                return "RU";
            default:
                return c.toUpperCase();
        }
    }

    private static String htmlUnescape(String s) {
        if (s == null || s.indexOf('&') < 0) return s == null ? "" : s;
        return s.replace("&quot;", "\"")
                .replace("&#39;", "'")
                .replace("&#x27;", "'")
                .replace("&lt;", "<")
                .replace("&gt;", ">")
                .replace("&nbsp;", " ")
                .replace("&amp;", "&");
    }

    private static HttpURLConnection openDirectConnection(String urlStr) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(urlStr).openConnection(Proxy.NO_PROXY);
        c.setConnectTimeout(10000);
        c.setReadTimeout(18000);
        return c;
    }

    private static String httpPostForm(String urlStr, java.util.Map<String, String> form) throws IOException {
        StringBuilder body = new StringBuilder();
        for (java.util.Map.Entry<String, String> en : form.entrySet()) {
            if (body.length() > 0) body.append('&');
            body.append(URLEncoder.encode(en.getKey(), "UTF-8"))
                    .append('=')
                    .append(URLEncoder.encode(en.getValue() == null ? "" : en.getValue(), "UTF-8"));
        }
        HttpURLConnection c = null;
        try {
            c = openDirectConnection(urlStr);
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/x-www-form-urlencoded;charset=UTF-8");
            c.setRequestProperty("User-Agent", "MarginNote/3.2");
            byte[] data = body.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8);
            OutputStream os = c.getOutputStream();
            os.write(data);
            os.close();
            int code = c.getResponseCode();
            if (code != 200) throw new IOException("HTTP " + code);
            return readUtf8(c.getInputStream());
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private static String md5Hex(String s) {
        try {
            java.security.MessageDigest md = java.security.MessageDigest.getInstance("MD5");
            return hexBytes(md.digest(s.getBytes(java.nio.charset.StandardCharsets.UTF_8)));
        } catch (Exception e) {
            throw new IllegalStateException("MD5 不可用");
        }
    }

    private static String sha256Hex(String s) {
        try {
            java.security.MessageDigest md = java.security.MessageDigest.getInstance("SHA-256");
            return hexBytes(md.digest(s.getBytes(java.nio.charset.StandardCharsets.UTF_8)));
        } catch (Exception e) {
            throw new IllegalStateException("SHA-256 不可用");
        }
    }

    private static String hexBytes(byte[] data) {
        StringBuilder sb = new StringBuilder(data.length * 2);
        for (byte b : data) sb.append(String.format("%02x", b));
        return sb.toString();
    }

    /** 有道 v3 签名规则：长度超过 20 时取前 10 + 长度 + 后 10。 */
    private static String youdaoTruncate(String q) {
        if (q == null) return "";
        if (q.length() <= 20) return q;
        return q.substring(0, 10) + q.length() + q.substring(q.length() - 10);
    }

    private static String baiduLang(String code) {
        String c = code == null ? "" : code.trim().toLowerCase();
        switch (c) {
            case "":
            case "auto":
                return "auto";
            case "zh-cn":
            case "zh-hans":
            case "zh":
                return "zh";
            case "zh-tw":
            case "zh-hk":
            case "zh-hant":
                return "cht";
            case "en":
            case "en-us":
            case "en-gb":
                return "en";
            case "ja":
            case "jp":
                return "jp";
            case "ko":
            case "kr":
                return "kor";
            case "fr":
                return "fra";
            case "de":
                return "de";
            case "es":
                return "spa";
            case "ru":
                return "ru";
            default:
                return c;
        }
    }

    private static String youdaoLang(String code) {
        String c = code == null ? "" : code.trim().toLowerCase();
        switch (c) {
            case "":
            case "auto":
                return "auto";
            case "zh-cn":
            case "zh-hans":
            case "zh":
                return "zh-CHS";
            case "zh-tw":
            case "zh-hk":
            case "zh-hant":
                return "zh-CHT";
            case "en":
            case "en-us":
            case "en-gb":
                return "en";
            case "ja":
            case "jp":
                return "ja";
            case "ko":
            case "kr":
                return "ko";
            case "fr":
                return "fr";
            case "de":
                return "de";
            case "es":
                return "es";
            case "ru":
                return "ru";
            default:
                return c;
        }
    }

    private static String baiduErrorText(String code) {
        switch (code) {
            case "52001": return "百度翻译请求超时，请稍后重试";
            case "52002": return "百度翻译系统错误，请稍后重试";
            case "52003": return "百度翻译未授权：请检查 APP ID 是否填写正确";
            case "54000": return "百度翻译必填参数为空：请检查 APP ID 和密钥";
            case "54001": return "百度翻译签名错误：请检查密钥是否填写正确";
            case "54003": return "百度翻译访问频率受限，请稍后再试";
            case "54004": return "百度翻译账户余额不足";
            case "54005": return "百度翻译长文本请求过于频繁，请稍后再试";
            case "58000": return "百度翻译拒绝访问：客户端 IP 不在白名单内（请清空开放平台的 IP 白名单）";
            case "58001": return "百度翻译不支持该语言方向";
            case "58002": return "百度翻译服务已关闭，请在百度翻译控制台开启";
            case "90107": return "百度翻译认证未通过或未生效，请先完成实名认证";
            default: return "百度翻译返回错误";
        }
    }

    private static String youdaoErrorText(String code) {
        switch (code) {
            case "101": return "有道翻译缺少必填参数";
            case "108": return "有道翻译应用 ID 无效，请检查应用 ID";
            case "110": return "有道翻译无相关服务，请在有道智云控制台开通文本翻译";
            case "113": return "有道翻译每秒访问超限，请稍后再试";
            case "202": return "有道翻译签名校验失败，请检查应用密钥";
            case "203": return "有道翻译拒绝访问：IP 不在可访问列表";
            case "205": return "有道翻译请求过于频繁";
            case "401": return "有道翻译账户已欠费";
            case "411": return "有道翻译访问频率受限";
            case "412": return "有道翻译长请求过于频繁";
            default: return "有道翻译返回错误";
        }
    }

    private static String sanitizeFileName(String name) {
        if (name == null || name.trim().isEmpty()) return "export.txt";
        String n = name.replaceAll("[\\\\/:*?\"<>|\\r\\n]", "_").trim();
        if (n.length() > 120) n = n.substring(0, 120);
        return n;
    }

    // ------------------------------------------------------------------ Activity 结果

    private String queryDisplayName(Uri uri) {
        String name = null;
        android.database.Cursor c = null;
        try {
            c = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null);
            if (c != null && c.moveToFirst()) {
                int idx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) name = c.getString(idx);
            }
        } catch (Exception e) {
            Log.w(TAG, "query name: " + e.getMessage());
        } finally {
            if (c != null) c.close();
        }
        if (name == null || name.isEmpty()) {
            String last = uri.getLastPathSegment();
            name = last != null ? last : "document.pdf";
        }
        return name;
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);

        if (requestCode == REQ_FILE_CHOOSER) {
            ValueCallback<Uri[]> cb = pendingFileCallback;
            pendingFileCallback = null;
            if (cb == null) return;
            Uri[] results = null;
            if (resultCode == RESULT_OK) {
                // 自己解析 data + clipData，兼容多选（WebView 自带 parseResult 在部分机型上只取单个）
                List<Uri> uris = collectUris(data);
                if (!uris.isEmpty()) results = uris.toArray(new Uri[0]);
            }
            cb.onReceiveValue(results);
            return;
        }

        if (requestCode == REQ_PICK_PDFS) {
            String folder = pendingImportFolderId;
            pendingImportFolderId = "";
            if (resultCode == RESULT_OK) {
                List<Uri> uris = collectUris(data);
                if (!uris.isEmpty()) handleImportUris(uris, folder, false);
            }
            return;
        }

        if (requestCode == REQ_PICK_IMAGES) {
            String reqId = pendingImageRequestId;
            pendingImageRequestId = "";
            if (resultCode != RESULT_OK) {
                notifyImagesPicked(reqId, null, 0, "已取消选择");
                return;
            }
            List<Uri> uris = collectUris(data);
            handlePickedImages(reqId, uris);
        }
    }

    // ------------------------------------------------------------------ 生命周期 / 返回键

    @Override
    public void onBackPressed() {
        if (webView == null) {
            super.onBackPressed();
            return;
        }
        // 先让前端处理（关闭书架/弹层 / 回到阅读页），未处理再退出
        webView.evaluateJavascript(
                "(window.__native && window.__native.handleBack && window.__native.handleBack()) === true",
                value -> {
                    if (!"true".equals(value)) {
                        finish();
                    }
                });
    }

    @Override
    protected void onDestroy() {
        io.shutdownNow();
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        if (server != null) server.stop();
        super.onDestroy();
    }
}
