package com.marginnote.lite;

import android.content.Context;
import android.content.res.AssetManager;
import android.net.Uri;
import android.util.Log;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.zip.GZIPOutputStream;

/**
 * 一个只监听 127.0.0.1 的极简 HTTP 服务器：
 *  - 把 APK 内的 assets（html/js/css/libs/cmaps）以 http 形式提供给 WebView，
 *    避免 file:// 下 Worker / fetch / IndexedDB 受限的问题；
 *  - 把书架里的 PDF 以 /__book/<id>.pdf 暴露，完整支持 HTTP Range（206），
 *    1GB / 千页级 PDF 可以被 pdf.js 按需分片读取，而不是整份读进内存；
 *  - /__bookdata/<id> 读写每本书独立的笔记数据（GET 读取 / POST 覆盖写入）。
 */
public final class AssetWebServer {

    private static final String TAG = "AssetWebServer";
    private static final int CACHE_LIMIT = 512 * 1024;
    /** 单书笔记 JSON 上限（含内嵌截图 base64），防止异常请求写爆磁盘。 */
    private static final long MAX_DATA_BODY = 256L * 1024 * 1024;

    private final Context appCtx;
    private final AssetManager assets;
    private final LibraryStore library;
    private final Map<String, byte[]> smallCache = new ConcurrentHashMap<>();
    private final Map<String, byte[]> gzipCache = new ConcurrentHashMap<>();

    private ServerSocket serverSocket;
    private int port;

    public AssetWebServer(Context ctx) {
        this(ctx, new LibraryStore(ctx));
    }

    AssetWebServer(Context ctx, LibraryStore library) {
        this.appCtx = ctx.getApplicationContext();
        this.assets = appCtx.getAssets();
        this.library = library;
    }

    public void start() throws IOException {
        serverSocket = new ServerSocket(0, 64, InetAddress.getByName("127.0.0.1"));
        port = serverSocket.getLocalPort();
        Thread t = new Thread(this::acceptLoop, "asset-http");
        t.setDaemon(true);
        t.start();
    }

    public void stop() {
        try {
            if (serverSocket != null) serverSocket.close();
        } catch (IOException ignored) {
        }
    }

    public String getBaseUrl() {
        return "http://127.0.0.1:" + port;
    }

    public String getBookUrl(String id) {
        return getBaseUrl() + "/__book/" + id + ".pdf";
    }

    // ------------------------------------------------------------------ accept

    private void acceptLoop() {
        while (!serverSocket.isClosed()) {
            try {
                Socket sock = serverSocket.accept();
                Thread worker = new Thread(() -> handle(sock), "asset-http-conn");
                worker.setDaemon(true);
                worker.start();
            } catch (IOException e) {
                if (serverSocket.isClosed()) break;
                Log.w(TAG, "accept: " + e.getMessage());
            }
        }
    }

    private static String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream(128);
        int c;
        boolean any = false;
        while ((c = in.read()) != -1) {
            any = true;
            if (c == '\n') break;
            if (c != '\r') buf.write(c);
            if (buf.size() > 8192) break;
        }
        if (!any) return null;
        return buf.toString(StandardCharsets.UTF_8.name());
    }

    private void handle(Socket sock) {
        try (Socket s = sock) {
            s.setSoTimeout(30000);
            s.setTcpNoDelay(true);
            InputStream in = new BufferedInputStream(s.getInputStream(), 8192);
            OutputStream out = new BufferedOutputStream(s.getOutputStream(), 65536);

            String requestLine = readLine(in);
            if (requestLine == null || requestLine.isEmpty()) return;
            String[] parts = requestLine.split(" ");
            String method = parts.length > 0 ? parts[0].toUpperCase(Locale.US) : "GET";
            String target = parts.length > 1 ? parts[1] : "/";

            boolean hasRange = false;
            long rangeStart = -1, rangeEnd = -1;
            long contentLength = -1;
            String line;
            while ((line = readLine(in)) != null && !line.isEmpty()) {
                int idx = line.indexOf(':');
                if (idx <= 0) continue;
                String key = line.substring(0, idx).trim().toLowerCase(Locale.US);
                if (key.equals("range")) {
                    long[] r = parseRange(line.substring(idx + 1).trim());
                    if (r != null) {
                        hasRange = true;
                        rangeStart = r[0];
                        rangeEnd = r[1];
                    }
                } else if (key.equals("content-length")) {
                    try {
                        contentLength = Long.parseLong(line.substring(idx + 1).trim());
                    } catch (NumberFormatException ignored) {
                    }
                }
            }

            // 去掉 query
            int q = target.indexOf('?');
            if (q >= 0) target = target.substring(0, q);
            try {
                target = URLDecoder.decode(target.replace("+", "%2B"), "UTF-8");
            } catch (Exception ignored) {
            }

            if (target.startsWith("/__book/") && target.endsWith(".pdf")) {
                String id = target.substring("/__book/".length(), target.length() - 4);
                serveBookPdf(out, id, method, hasRange, rangeStart, rangeEnd);
            } else if (target.startsWith("/__bookdata/")) {
                String id = target.substring("/__bookdata/".length());
                if (method.equals("POST")) {
                    receiveBookData(in, out, id, contentLength);
                } else {
                    serveBookData(out, method, id);
                }
            } else if (target.equals("/__ping")) {
                sendBytes(out, method, 200, "text/plain; charset=utf-8",
                        "ok".getBytes(StandardCharsets.UTF_8), true);
            } else {
                serveAsset(out, method, target, hasRange, rangeStart, rangeEnd);
            }
            out.flush();
        } catch (Exception e) {
            Log.d(TAG, "conn: " + e.getMessage());
        }
    }

    /** bytes=start-end / bytes=start- / bytes=-suffix */
    private static long[] parseRange(String header) {
        if (header == null || !header.startsWith("bytes=")) return null;
        String spec = header.substring(6);
        int comma = spec.indexOf(',');
        if (comma >= 0) spec = spec.substring(0, comma);
        int dash = spec.indexOf('-');
        if (dash < 0) return null;
        try {
            String a = spec.substring(0, dash).trim();
            String b = spec.substring(dash + 1).trim();
            if (a.isEmpty()) {
                long suffix = Long.parseLong(b);
                return new long[]{-suffix, -1}; // 负数表示后缀长度
            }
            long start = Long.parseLong(a);
            long end = b.isEmpty() ? -1 : Long.parseLong(b);
            return new long[]{start, end};
        } catch (NumberFormatException e) {
            return null;
        }
    }

    // ------------------------------------------------------------------ assets

    private static String mimeFor(String path) {
        String p = path.toLowerCase(Locale.US);
        if (p.endsWith(".html") || p.endsWith(".htm")) return "text/html; charset=utf-8";
        if (p.endsWith(".js") || p.endsWith(".mjs")) return "application/javascript; charset=utf-8";
        if (p.endsWith(".css")) return "text/css; charset=utf-8";
        if (p.endsWith(".json")) return "application/json; charset=utf-8";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".webp")) return "image/webp";
        if (p.endsWith(".gif")) return "image/gif";
        if (p.endsWith(".ico")) return "image/x-icon";
        if (p.endsWith(".pdf")) return "application/pdf";
        if (p.endsWith(".wasm")) return "application/wasm";
        if (p.endsWith(".txt") || p.endsWith(".md")) return "text/plain; charset=utf-8";
        if (p.endsWith(".bcmap")) return "application/octet-stream";
        return "application/octet-stream";
    }

    private static byte[] gzip(byte[] raw) {
        try {
            ByteArrayOutputStream bos = new ByteArrayOutputStream(raw.length / 2 + 64);
            try (GZIPOutputStream gz = new GZIPOutputStream(bos)) {
                gz.write(raw);
            }
            return bos.toByteArray();
        } catch (IOException e) {
            return null;
        }
    }

    private byte[] loadAsset(String rel) {
        if (rel.contains("..") || rel.startsWith("/")) return null;
        byte[] cached = smallCache.get(rel);
        if (cached != null) return cached;
        try (InputStream is = assets.open(rel)) {
            ByteArrayOutputStream bos = new ByteArrayOutputStream(64 * 1024);
            byte[] buf = new byte[32768];
            int n;
            while ((n = is.read(buf)) != -1) bos.write(buf, 0, n);
            byte[] data = bos.toByteArray();
            if (data.length <= CACHE_LIMIT) smallCache.put(rel, data);
            return data;
        } catch (IOException e) {
            return null;
        }
    }

    private void serveAsset(OutputStream out, String method, String path,
                            boolean hasRange, long rs, long re) throws IOException {
        String rel = path.startsWith("/") ? path.substring(1) : path;
        if (rel.isEmpty()) rel = "index.html";
        if (rel.endsWith("/")) rel = rel + "index.html";

        byte[] data = loadAsset(rel);
        if (data == null && rel.endsWith(".gz")) {
            // 兼容兜底：Android Gradle 打包时会自动解压 assets 里的 .gz 文件，
            // 若前端请求 xxx.gz 而资源只剩未压缩版，则现场 gzip 后返回。
            String rawPath = rel.substring(0, rel.length() - 3);
            byte[] cached = gzipCache.get(rel);
            if (cached != null) {
                data = cached;
            } else {
                byte[] raw = loadAsset(rawPath);
                if (raw != null) {
                    data = gzip(raw);
                    if (data != null && data.length < 8 * 1024 * 1024) gzipCache.put(rel, data);
                }
            }
        }
        if (data == null) {
            byte[] body = ("404 Not Found: " + rel).getBytes(StandardCharsets.UTF_8);
            sendBytes(out, method, 404, "text/plain; charset=utf-8", body, true);
            return;
        }

        String mime = mimeFor(rel);
        if (!hasRange) {
            sendBytes(out, method, 200, mime, data, true);
            return;
        }

        long total = data.length;
        long start, end;
        if (rs < 0) { // suffix
            start = Math.max(0, total + rs);
            end = total - 1;
        } else {
            start = rs;
            end = (re < 0 || re >= total) ? total - 1 : re;
        }
        if (start >= total || start > end) {
            String hdr = "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */" + total + "\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
            out.write(hdr.getBytes(StandardCharsets.UTF_8));
            return;
        }
        int len = (int) (end - start + 1);
        StringBuilder sb = new StringBuilder();
        sb.append("HTTP/1.1 206 Partial Content\r\n");
        sb.append("Content-Type: ").append(mime).append("\r\n");
        sb.append("Content-Length: ").append(len).append("\r\n");
        sb.append("Content-Range: bytes ").append(start).append('-').append(end).append('/').append(total).append("\r\n");
        sb.append("Accept-Ranges: bytes\r\n");
        sb.append("Cache-Control: no-store\r\n");
        sb.append("Connection: close\r\n\r\n");
        out.write(sb.toString().getBytes(StandardCharsets.UTF_8));
        if (!method.equals("HEAD")) out.write(data, (int) start, len);
    }

    private void sendBytes(OutputStream out, String method, int status, String mime,
                           byte[] data, boolean cacheOff) throws IOException {
        StringBuilder sb = new StringBuilder();
        sb.append("HTTP/1.1 ").append(status).append(' ').append(reason(status)).append("\r\n");
        sb.append("Content-Type: ").append(mime).append("\r\n");
        sb.append("Content-Length: ").append(data.length).append("\r\n");
        sb.append("Accept-Ranges: bytes\r\n");
        if (cacheOff) sb.append("Cache-Control: no-store\r\n");
        sb.append("Connection: close\r\n\r\n");
        out.write(sb.toString().getBytes(StandardCharsets.UTF_8));
        if (!method.equals("HEAD")) out.write(data);
    }

    private static String reason(int status) {
        switch (status) {
            case 200: return "OK";
            case 206: return "Partial Content";
            case 400: return "Bad Request";
            case 404: return "Not Found";
            case 405: return "Method Not Allowed";
            case 413: return "Payload Too Large";
            case 416: return "Range Not Satisfiable";
            case 500: return "Internal Server Error";
            default: return "OK";
        }
    }

    // ------------------------------------------------------------------ 书架 PDF（Range 流式）

    private void serveBookPdf(OutputStream out, String id, String method,
                              boolean hasRange, long rs, long re) throws IOException {
        // 优先按 library.json 里的引用（content:// URI）直接读取原文件，不复制副本
        String source = library.findBookSource(id);
        if (source != null && !source.isEmpty()) {
            serveReferencedPdf(out, source, method, hasRange, rs, re);
            return;
        }
        // 兼容旧版本：此前导入时复制到应用私有目录的 books/<id>.pdf 仍可读取
        File f = library.bookFile(id);
        if (f == null || !f.exists() || !f.isFile()) {
            sendBytes(out, method, 404, "text/plain; charset=utf-8",
                    "Book not found".getBytes(StandardCharsets.UTF_8), true);
            return;
        }
        long size = f.length();
        long start, end;
        int status;
        if (hasRange) {
            if (rs < 0) {
                start = Math.max(0, size + rs);
                end = size - 1;
            } else {
                start = rs;
                end = (re < 0 || re >= size) ? size - 1 : re;
            }
            if (start >= size || start > end) {
                String hdr = "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */" + size
                        + "\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                out.write(hdr.getBytes(StandardCharsets.UTF_8));
                return;
            }
            status = 206;
        } else {
            start = 0;
            end = size - 1;
            status = 200;
        }
        long len = Math.max(0, end - start + 1);

        StringBuilder sb = new StringBuilder();
        sb.append("HTTP/1.1 ").append(status).append(' ').append(reason(status)).append("\r\n");
        sb.append("Content-Type: application/pdf\r\n");
        sb.append("Content-Length: ").append(len).append("\r\n");
        sb.append("Accept-Ranges: bytes\r\n");
        if (status == 206) {
            sb.append("Content-Range: bytes ").append(start).append('-').append(end).append('/').append(size).append("\r\n");
        }
        sb.append("Cache-Control: no-store\r\n");
        sb.append("Connection: close\r\n\r\n");
        out.write(sb.toString().getBytes(StandardCharsets.UTF_8));
        if (method.equals("HEAD") || len == 0) return;

        try (RandomAccessFile raf = new RandomAccessFile(f, "r")) {
            raf.seek(start);
            byte[] buf = new byte[65536];
            long remain = len;
            while (remain > 0) {
                int want = (int) Math.min(buf.length, remain);
                int n = raf.read(buf, 0, want);
                if (n <= 0) break;
                out.write(buf, 0, n);
                remain -= n;
            }
        }
    }

    /** 直接通过 ContentResolver 按 Range 流式读取引用的原 PDF（不复制文件）。 */
    private void serveReferencedPdf(OutputStream out, String source, String method,
                                    boolean hasRange, long rs, long re) throws IOException {
        Uri uri;
        try {
            uri = Uri.parse(source);
        } catch (Exception e) {
            sendBytes(out, method, 404, "text/plain; charset=utf-8",
                    "Book not found".getBytes(StandardCharsets.UTF_8), true);
            return;
        }
        long size = LibraryStore.uriSize(appCtx, uri);
        if (size <= 0) {
            sendBytes(out, method, 404, "text/plain; charset=utf-8",
                    "Book not found".getBytes(StandardCharsets.UTF_8), true);
            return;
        }
        long start, end;
        int status;
        if (hasRange) {
            if (rs < 0) {
                start = Math.max(0, size + rs);
                end = size - 1;
            } else {
                start = rs;
                end = (re < 0 || re >= size) ? size - 1 : re;
            }
            if (start >= size || start > end) {
                String hdr = "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */" + size
                        + "\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                out.write(hdr.getBytes(StandardCharsets.UTF_8));
                return;
            }
            status = 206;
        } else {
            start = 0;
            end = size - 1;
            status = 200;
        }
        long len = Math.max(0, end - start + 1);

        StringBuilder sb = new StringBuilder();
        sb.append("HTTP/1.1 ").append(status).append(' ').append(reason(status)).append("\r\n");
        sb.append("Content-Type: application/pdf\r\n");
        sb.append("Content-Length: ").append(len).append("\r\n");
        sb.append("Accept-Ranges: bytes\r\n");
        if (status == 206) {
            sb.append("Content-Range: bytes ").append(start).append('-').append(end).append('/').append(size).append("\r\n");
        }
        sb.append("Cache-Control: no-store\r\n");
        sb.append("Connection: close\r\n\r\n");
        out.write(sb.toString().getBytes(StandardCharsets.UTF_8));
        if (method.equals("HEAD") || len == 0) return;

        InputStream in = null;
        try {
            in = appCtx.getContentResolver().openInputStream(uri);
            if (in == null) return;
            long toSkip = start;
            byte[] skipBuf = null;
            while (toSkip > 0) {
                long n = in.skip(toSkip);
                if (n > 0) {
                    toSkip -= n;
                    continue;
                }
                if (skipBuf == null) skipBuf = new byte[8192];
                int r = in.read(skipBuf, 0, (int) Math.min(skipBuf.length, toSkip));
                if (r < 0) return;
                toSkip -= r;
            }
            byte[] buf = new byte[65536];
            long remain = len;
            while (remain > 0) {
                int want = (int) Math.min(buf.length, remain);
                int n = in.read(buf, 0, want);
                if (n <= 0) break;
                out.write(buf, 0, n);
                remain -= n;
            }
        } catch (IOException e) {
            Log.w(TAG, "read source failed: " + e.getMessage());
        } finally {
            if (in != null) {
                try {
                    in.close();
                } catch (IOException ignored) {
                }
            }
        }
    }

    // ------------------------------------------------------------------ 单书笔记数据

    private void serveBookData(OutputStream out, String method, String id) throws IOException {
        if (!LibraryStore.isValidId(id)) {
            sendBytes(out, method, 400, "text/plain; charset=utf-8",
                    "Bad id".getBytes(StandardCharsets.UTF_8), true);
            return;
        }
        File f = library.dataFile(id);
        if (f == null || !f.exists()) {
            sendBytes(out, method, 200, "application/json; charset=utf-8",
                    "{}".getBytes(StandardCharsets.UTF_8), true);
            return;
        }
        byte[] data;
        try {
            data = readFileBytes(f);
        } catch (IOException e) {
            sendBytes(out, method, 500, "text/plain; charset=utf-8",
                    "Read failed".getBytes(StandardCharsets.UTF_8), true);
            return;
        }
        sendBytes(out, method, 200, "application/json; charset=utf-8", data, true);
    }

    /** POST /__bookdata/<id>：把请求体流式写入临时文件，成功后原子替换。 */
    private void receiveBookData(InputStream in, OutputStream out, String id, long contentLength) throws IOException {
        if (!LibraryStore.isValidId(id)) {
            sendBytes(out, "POST", 400, "text/plain; charset=utf-8",
                    "Bad id".getBytes(StandardCharsets.UTF_8), true);
            return;
        }
        if (contentLength <= 0) {
            sendBytes(out, "POST", 400, "text/plain; charset=utf-8",
                    "Missing Content-Length".getBytes(StandardCharsets.UTF_8), true);
            return;
        }
        if (contentLength > MAX_DATA_BODY) {
            sendBytes(out, "POST", 413, "text/plain; charset=utf-8",
                    "Payload too large".getBytes(StandardCharsets.UTF_8), true);
            return;
        }
        File target = library.dataFile(id);
        File dir = target.getParentFile();
        if (dir != null && !dir.exists()) dir.mkdirs();
        File tmp = new File(dir, target.getName() + ".tmp");
        long remain = contentLength;
        try (FileOutputStream fos = new FileOutputStream(tmp)) {
            byte[] buf = new byte[65536];
            while (remain > 0) {
                int n = in.read(buf, 0, (int) Math.min(buf.length, remain));
                if (n <= 0) break;
                fos.write(buf, 0, n);
                remain -= n;
            }
        } catch (IOException e) {
            //noinspection ResultOfMethodCallIgnored
            tmp.delete();
            sendBytes(out, "POST", 500, "text/plain; charset=utf-8",
                    "Write failed".getBytes(StandardCharsets.UTF_8), true);
            return;
        }
        if (remain > 0) {
            //noinspection ResultOfMethodCallIgnored
            tmp.delete();
            sendBytes(out, "POST", 400, "text/plain; charset=utf-8",
                    "Incomplete body".getBytes(StandardCharsets.UTF_8), true);
            return;
        }
        // 优先直接覆盖重命名，避免先删旧文件再重命名失败导致数据丢失
        if (!tmp.renameTo(target)) {
            if (target.exists()) {
                //noinspection ResultOfMethodCallIgnored
                target.delete();
            }
            if (!tmp.renameTo(target)) {
                //noinspection ResultOfMethodCallIgnored
                tmp.delete();
                sendBytes(out, "POST", 500, "text/plain; charset=utf-8",
                        "Rename failed".getBytes(StandardCharsets.UTF_8), true);
                return;
            }
        }
        sendBytes(out, "POST", 200, "application/json; charset=utf-8",
                "{\"ok\":true}".getBytes(StandardCharsets.UTF_8), true);
    }

    private static byte[] readFileBytes(File f) throws IOException {
        try (InputStream is = new FileInputStream(f)) {
            ByteArrayOutputStream bos = new ByteArrayOutputStream((int) Math.min(f.length(), 1 << 20));
            byte[] buf = new byte[65536];
            int n;
            while ((n = is.read(buf)) != -1) bos.write(buf, 0, n);
            return bos.toByteArray();
        }
    }
}
