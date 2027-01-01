package com.marginnote.lite;

import android.content.ContentResolver;
import android.content.Context;
import android.content.res.AssetFileDescriptor;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.OutputStreamWriter;
import java.io.Reader;
import java.io.Writer;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.Locale;

/**
 * 书架（本地书库）存储：
 *   <root>/library.json    书架元数据（目录 + 书籍 + 上次阅读的书）
 *   <root>/data/<id>.json  每本书独立的笔记 / 脑图 / 涂鸦数据
 * PDF 只保存 content:// 引用（book.source），不复制原文件；
 * 旧版本导入时留下的 <root>/books/<id>.pdf 副本仍作为兼容回退读取。
 */
final class LibraryStore {

    private static final SecureRandom RND = new SecureRandom();

    private final File root;
    private final File booksDir;
    private final File dataDir;

    LibraryStore(File root) {
        this.root = root;
        this.booksDir = new File(root, "books");
        this.dataDir = new File(root, "data");
        if (!booksDir.exists()) booksDir.mkdirs();
        if (!dataDir.exists()) dataDir.mkdirs();
    }

    LibraryStore(Context ctx) {
        this(new File(ctx.getFilesDir(), "library"));
    }

    File rootDir() {
        return root;
    }

    File booksDir() {
        return booksDir;
    }

    File dataDir() {
        return dataDir;
    }

    static boolean isValidId(String id) {
        return id != null && id.matches("[A-Za-z0-9_-]{1,64}");
    }

    static String newBookId() {
        long t = System.currentTimeMillis();
        return "book_" + Long.toString(t, 36) + "_" + Integer.toString(RND.nextInt(46656), 36);
    }

    File bookFile(String id) {
        if (!isValidId(id)) return null;
        return new File(booksDir, id + ".pdf");
    }

    File dataFile(String id) {
        if (!isValidId(id)) return null;
        return new File(dataDir, id + ".json");
    }

    private File libraryFile() {
        return new File(root, "library.json");
    }

    // ------------------------------------------------------------------ library.json

    synchronized String readLibraryJson() {
        File f = libraryFile();
        if (!f.exists()) return "";
        try {
            return readText(f);
        } catch (IOException e) {
            return "";
        }
    }

    synchronized boolean writeLibraryJson(String json) {
        return writeTextAtomically(libraryFile(), json == null ? "{}" : json);
    }

    // ------------------------------------------------------------------ 单书数据

    synchronized boolean writeData(String id, String json) {
        File f = dataFile(id);
        if (f == null) return false;
        return writeTextAtomically(f, json == null ? "{}" : json);
    }

    String readData(String id) {
        File f = dataFile(id);
        if (f == null || !f.exists()) return "";
        try {
            return readText(f);
        } catch (IOException e) {
            return "";
        }
    }

    // ------------------------------------------------------------------ 导入 / 删除

    /** 登记一个 PDF 引用（不复制文件），返回 {id,title,size,source}。 */
    JSONObject importUri(Context ctx, Uri uri, String title) {
        if (uri == null) throw new IllegalArgumentException("无效的文件地址");
        verifyPdf(ctx, uri);
        long size = uriSize(ctx, uri);
        if (size < 0) size = 0;
        try {
            JSONObject obj = new JSONObject();
            obj.put("id", newBookId());
            obj.put("title", (title == null || title.trim().isEmpty()) ? "未命名.pdf" : title.trim());
            obj.put("size", size);
            obj.put("source", uri.toString());
            return obj;
        } catch (Exception e) {
            throw new IllegalStateException("元数据生成失败");
        }
    }

    /** 读取 library.json，返回某本书登记的 PDF 引用：content:// URI 或旧版副本路径。 */
    synchronized String findBookSource(String id) {
        if (!isValidId(id)) return "";
        String raw = readLibraryJson();
        if (raw == null || raw.isEmpty()) return "";
        try {
            JSONArray books = new JSONObject(raw).optJSONArray("books");
            if (books == null) return "";
            for (int i = 0; i < books.length(); i++) {
                JSONObject b = books.optJSONObject(i);
                if (b != null && id.equals(b.optString("id"))) return b.optString("source", "");
            }
        } catch (Exception ignored) {
        }
        return "";
    }

    /** 校验 URI 指向的内容是 PDF（前 4KB 内含 %pdf-，不区分大小写），与桌面端一致。 */
    static void verifyPdf(Context ctx, Uri uri) {
        byte[] head = new byte[4096];
        int n = 0;
        try (InputStream is = ctx.getContentResolver().openInputStream(uri)) {
            if (is == null) throw new IllegalStateException("无法读取文件");
            while (n < head.length) {
                int r = is.read(head, n, head.length - n);
                if (r < 0) break;
                n += r;
            }
        } catch (IOException e) {
            throw new IllegalStateException("无法读取文件：" + e.getMessage());
        }
        String s = new String(head, 0, n, StandardCharsets.ISO_8859_1).toLowerCase(Locale.US);
        if (!s.contains("%pdf-")) throw new IllegalStateException("不是有效的 PDF 文件");
    }

    /** 查询 content:// 或 file:// 的字节数；无法确定时返回 -1。 */
    static long uriSize(Context ctx, Uri uri) {
        if (uri == null) return -1;
        if ("file".equals(uri.getScheme()) && uri.getPath() != null) {
            File f = new File(uri.getPath());
            if (f.isFile()) return f.length();
        }
        ContentResolver cr = ctx.getContentResolver();
        try (AssetFileDescriptor afd = cr.openAssetFileDescriptor(uri, "r")) {
            if (afd != null && afd.getLength() >= 0) return afd.getLength();
        } catch (Exception ignored) {
        }
        try (Cursor c = cr.query(uri, new String[]{OpenableColumns.SIZE}, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int idx = c.getColumnIndex(OpenableColumns.SIZE);
                if (idx >= 0 && !c.isNull(idx)) return c.getLong(idx);
            }
        } catch (Exception ignored) {
        }
        return -1;
    }

    /** 删除一本书的笔记数据与旧版内部副本；不触碰用户的原 PDF 文件。 */
    synchronized void deleteBookFiles(String id) {
        // 旧版本复制进来的内部副本（如有）属于应用自己的文件，可以清理
        File b = bookFile(id);
        if (b != null && b.exists()) {
            //noinspection ResultOfMethodCallIgnored
            b.delete();
        }
        File d = dataFile(id);
        if (d != null && d.exists()) {
            //noinspection ResultOfMethodCallIgnored
            d.delete();
        }
    }

    // ------------------------------------------------------------------ IO 工具

    static String readText(File f) throws IOException {
        StringBuilder sb = new StringBuilder((int) Math.min(Math.max(f.length(), 64), 16 * 1024 * 1024));
        try (Reader r = new InputStreamReader(new FileInputStream(f), StandardCharsets.UTF_8)) {
            char[] buf = new char[32768];
            int n;
            while ((n = r.read(buf)) != -1) sb.append(buf, 0, n);
        }
        return sb.toString();
    }

    static boolean writeTextAtomically(File target, String text) {
        File dir = target.getParentFile();
        if (dir != null && !dir.exists()) dir.mkdirs();
        File tmp = new File(dir, target.getName() + ".tmp");
        try {
            try (Writer w = new OutputStreamWriter(new FileOutputStream(tmp), StandardCharsets.UTF_8)) {
                w.write(text);
            }
            // 优先直接覆盖重命名，避免先删旧文件再重命名失败导致数据丢失
            if (tmp.renameTo(target)) return true;
            if (target.exists()) {
                //noinspection ResultOfMethodCallIgnored
                target.delete();
            }
            return tmp.renameTo(target);
        } catch (IOException e) {
            //noinspection ResultOfMethodCallIgnored
            tmp.delete();
            return false;
        }
    }
}
