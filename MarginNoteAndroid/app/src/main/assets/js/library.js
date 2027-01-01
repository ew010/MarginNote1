/* ============================================================
   MarginNote Lite —— 书架（目录 / 导入 / 每本书独立数据同步）
   - 原生环境：AndroidApp Bridge（library.json）+ 本地 HTTP /__book/<id>.pdf 与 /__bookdata/<id>
   - 桌面环境（Windows / macOS 版）：window.MNDesktop + 本地服务 /__api/*、/__book/<id>.pdf、/__bookdata/<id>
   - 浏览器环境：IndexedDB（同源持久化，行为与原生一致）
   - 每本书的摘录、脑图节点、涂鸦自动保存；打开书籍时自动加载对应数据
   ============================================================ */
(function () {
  'use strict';

  var native = !!(window.AndroidApp && window.AndroidApp.isNative && window.AndroidApp.isNative());
  // 桌面版（Windows / macOS 客户端内嵌的本地服务）：通过 HTTP API 读写书库文件
  var desktop = !!(window.MNDesktop && (typeof window.MNDesktop.isDesktop === 'function'
    ? window.MNDesktop.isDesktop() : window.MNDesktop.isDesktop));

  // ============================================================
  // 0. 通用工具
  // ============================================================
  function genId(prefix) {
    return prefix + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  var ICON = {
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    folder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
    folderPlus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 11v5M9.5 13.5h5"/></svg>',
    upload: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 15V4m0 0L8 8m4-4 4 4"/><path d="M5 14v4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4"/></svg>',
    book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H11v16H5.5A1.5 1.5 0 0 1 4 18.5z"/><path d="M20 5.5A1.5 1.5 0 0 0 18.5 4H13v16h5.5a1.5 1.5 0 0 0 1.5-1.5z"/></svg>',
    edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17z"/><path d="M13.5 6.5l3 3"/></svg>',
    move: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M9 13h7m0 0-2.5-2.5M16 13l-2.5 2.5"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V4.8h6V7M6.5 7l.8 12.2A1.5 1.5 0 0 0 8.8 20.6h6.4a1.5 1.5 0 0 0 1.5-1.4L17.5 7"/><path d="M10 11v5.5M14 11v5.5"/></svg>',
    more: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="5" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.6" fill="currentColor" stroke="none"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
    back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>',
    shelf: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 20V5.5A1.5 1.5 0 0 1 4.5 4H7v16H4.5A1.5 1.5 0 0 1 3 20z"/><path d="M7 5.5A1.5 1.5 0 0 1 8.5 4H11v16H8.5A1.5 1.5 0 0 1 7 18.5z"/><path d="m14 5.2 3-.8 3.4 14.9-3 .7z"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>'
  };

  // ============================================================
  // 1. 存储适配层
  // ============================================================
  var idbPromise = null;
  function openIdb() {
    if (idbPromise) return idbPromise;
    idbPromise = new Promise(function (resolve, reject) {
      if (!window.indexedDB) { reject(new Error('当前环境不支持 IndexedDB')); return; }
      var req = indexedDB.open('mn_library', 1);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
        if (!db.objectStoreNames.contains('pdfs')) db.createObjectStore('pdfs');
        if (!db.objectStoreNames.contains('data')) db.createObjectStore('data');
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error('IndexedDB 打开失败')); };
    });
    return idbPromise;
  }

  function idbGet(store, key) {
    return openIdb().then(function (db) {
      return new Promise(function (res, rej) {
        var tx = db.transaction(store, 'readonly');
        var r = tx.objectStore(store).get(key);
        r.onsuccess = function () { res(r.result); };
        r.onerror = function () { rej(r.error); };
      });
    });
  }

  function idbPut(store, key, val) {
    return openIdb().then(function (db) {
      return new Promise(function (res, rej) {
        var tx = db.transaction(store, 'readwrite');
        var r = tx.objectStore(store).put(val, key);
        r.onsuccess = function () { res(true); };
        r.onerror = function () { rej(r.error); };
      });
    });
  }

  function idbDel(store, key) {
    return openIdb().then(function (db) {
      return new Promise(function (res, rej) {
        var tx = db.transaction(store, 'readwrite');
        var r = tx.objectStore(store).delete(key);
        r.onsuccess = function () { res(true); };
        r.onerror = function () { rej(r.error); };
      });
    });
  }

  // 打开前探测原 PDF 是否还在：只存引用时，原文件可能被移动/删除
  function headCheckPdf(url) {
    return fetch(url, { method: 'HEAD', cache: 'no-store' }).then(function (r) {
      if (r.status === 404) throw new Error('找不到原 PDF 文件（可能已被移动或删除）');
      return url;
    }).catch(function (e) {
      if (e && e.message && e.message.indexOf('找不到原 PDF') === 0) throw e;
      return url;
    });
  }

  var Store = {
    loadLibrary: function () {
      if (native) {
        try {
          var s = window.AndroidApp.libraryGet ? AndroidApp.libraryGet() : '';
          return Promise.resolve(s ? JSON.parse(s) : null);
        } catch (e) { return Promise.resolve(null); }
      }
      if (desktop) {
        return fetch('/__api/library', { cache: 'no-store' })
          .then(function (r) { return r.ok ? r.text() : ''; })
          .then(function (t) {
            if (!t) return null;
            try { return JSON.parse(t); } catch (e) { return null; }
          })
          .catch(function () { return null; });
      }
      return idbGet('kv', 'library').then(function (s) {
        return s ? JSON.parse(s) : null;
      }).catch(function () { return null; });
    },
    saveLibraryJson: function (json) {
      if (native) {
        try {
          if (window.AndroidApp.librarySave) AndroidApp.librarySave(json);
        } catch (e) {}
        return Promise.resolve(true);
      }
      if (desktop) {
        return fetch('/__api/library', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: json
        }).then(function (r) { return r.ok; }).catch(function () { return false; });
      }
      return idbPut('kv', 'library', json).catch(function () { return false; });
    },
    loadBookDataJson: function (bookId) {
      if (native || desktop) {
        return fetch('/__bookdata/' + encodeURIComponent(bookId), { cache: 'no-store' })
          .then(function (r) { return r.ok ? r.text() : ''; })
          .then(function (t) { return t || ''; })
          .catch(function () { return ''; });
      }
      return idbGet('data', bookId).then(function (s) { return s || ''; }).catch(function () { return ''; });
    },
    saveBookDataJson: function (bookId, json) {
      if (native || desktop) {
        return fetch('/__bookdata/' + encodeURIComponent(bookId), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: json
        }).then(function (r) { return r.ok; }).catch(function () { return false; });
      }
      return idbPut('data', bookId, json).then(function () { return true; }).catch(function () { return false; });
    },
    saveBookDataSyncJson: function (bookId, json) {
      if (!native || !window.AndroidApp.saveBookDataSync) return null;
      try { return !!AndroidApp.saveBookDataSync(bookId, json); } catch (e) { return false; }
    },
    getPdfUrl: function (book) {
      if (native) {
        try {
          var u = AndroidApp.getBookUrl ? AndroidApp.getBookUrl(book.id) : '';
          return u ? Promise.resolve(u).then(headCheckPdf) : Promise.resolve('');
        } catch (e) { return Promise.resolve(''); }
      }
      if (desktop) {
        var url = '/__book/' + encodeURIComponent(book.id) + '.pdf';
        return book && book.source ? Promise.resolve(url).then(headCheckPdf) : Promise.resolve(url);
      }
      return idbGet('pdfs', book.id).then(function (blob) {
        return blob ? URL.createObjectURL(blob) : '';
      }).catch(function () { return ''; });
    },
    putPdfBlob: function (bookId, blob) {
      return idbPut('pdfs', bookId, blob);
    },
    deleteBookFiles: function (bookId) {
      if (native) {
        try { if (window.AndroidApp.deleteBookFiles) AndroidApp.deleteBookFiles(bookId); } catch (e) {}
        return Promise.resolve(true);
      }
      if (desktop) {
        return fetch('/__api/book/' + encodeURIComponent(bookId), { method: 'DELETE' })
          .then(function (r) { return r.ok; }).catch(function () { return false; });
      }
      return Promise.all([
        idbDel('pdfs', bookId).catch(function () {}),
        idbDel('data', bookId).catch(function () {})
      ]).then(function () { return true; });
    },
    importBrowserFiles: function (files) {
      if (desktop) return Promise.reject(new Error('桌面版只登记原文件引用，请使用「导入 PDF」选择文件'));
      var out = [];
      var chain = Promise.resolve();
      files.forEach(function (f) {
        if (!f) return;
        if (!isPdfFile(f)) return;
        var id = genId('book');
        chain = chain.then(function () {
          return Store.putPdfBlob(id, f).then(function () {
            out.push({ id: id, title: f.name || '未命名.pdf', size: f.size || 0 });
          });
        });
      });
      return chain.then(function () { return out; });
    }
  };

  function isPdfFile(f) {
    return !!(f && (f.type === 'application/pdf' || /\.pdf$/i.test(f.name || '')));
  }

  // 桌面版：通过本地服务弹出系统文件选择框，只登记原文件路径（不复制 PDF）
  function deskPickBooks() {
    return fetch('/__api/pick', { method: 'POST', cache: 'no-store' }).then(function (r) {
      return r.text().then(function (txt) {
        var j = null;
        try { j = JSON.parse(txt); } catch (e) {}
        if (!j) {
          var detail = (txt || '').trim().slice(0, 200);
          throw new Error(detail
            ? '无法打开文件选择框（HTTP ' + r.status + '：' + detail + '）'
            : '无法打开文件选择框（HTTP ' + r.status + '）');
        }
        if (!r.ok && j.errors && j.errors.length) throw new Error(j.errors[0]);
        if (!r.ok && j.error) throw new Error(j.error);
        return { books: j.books || [], errors: j.errors || [] };
      });
    });
  }

  function deskPickAndImport(folderId) {
    showBusy('正在选择 PDF…');
    deskPickBooks().then(function (res) {
      hideBusy();
      var books = res.books;
      if (!books.length) {
        if (res.errors && res.errors.length) showToast('导入失败：' + res.errors[0], 3600);
        return;
      }
      if (res.errors && res.errors.length) showToast('部分文件无法导入：' + res.errors[0], 3600);
      var folder = folderId && lib.folders.some(function (f) { return f.id === folderId; }) ? folderId : null;
      return handleImportEvents([{ seq: genId('ev'), folderId: folder, books: books, open: books.length === 1, dedupe: false }]);
    }).catch(function (err) {
      hideBusy();
      showToast('导入失败：' + (err && err.message ? err.message : err), 3600);
    });
  }

  // 桌面版：导出文件直接写到数据目录的「导出」文件夹，并在提示条里给出完整路径
  if (desktop) {
    var deskBlobMap = new Map();
    var _deskCreate = URL.createObjectURL.bind(URL);
    URL.createObjectURL = function (obj) {
      var u = _deskCreate(obj);
      if (obj instanceof Blob) {
        if (deskBlobMap.size > 40) {
          var firstKey = deskBlobMap.keys().next().value;
          deskBlobMap.delete(firstKey);
        }
        deskBlobMap.set(u, obj);
      }
      return u;
    };
    var _deskAnchorClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.download && this.href && this.href.indexOf('blob:') === 0 && deskBlobMap.has(this.href)) {
        var dblob = deskBlobMap.get(this.href);
        deskBlobMap.delete(this.href);
        var dname = this.download || 'margin_note_export';
        showToast('正在导出 ' + dname + '…', 1500);
        fetch('/__api/export?name=' + encodeURIComponent(dname), { method: 'POST', body: dblob })
          .then(function (r) { return r.json(); })
          .then(function (j) {
            if (j && j.ok) showToast('已导出到：' + j.path, 5600);
            else showToast('导出失败：' + ((j && j.error) || '未知错误'), 4200);
          })
          .catch(function (e) { showToast('导出失败：' + (e && e.message ? e.message : e), 4200); });
        return;
      }
      _deskAnchorClick.call(this);
    };

    // 页面存活心跳 + 关闭时告别：桌面端由本地服务按此判断窗口是否还开着，及时退出进程
    var _deskBeat = function () {
      try { fetch('/__api/ping', { cache: 'no-store' }).catch(function () {}); } catch (e) {}
    };
    setInterval(_deskBeat, 10000);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) _deskBeat();
    });
    window.addEventListener('pagehide', function () {
      try { if (navigator.sendBeacon) navigator.sendBeacon('/__api/bye', '1'); } catch (e) {}
    });
  }

  // ============================================================
  // 2. 书架数据与 UI 状态
  // ============================================================
  var lib = { version: 1, folders: [], books: [], lastBookId: null };

  var currentBookId = null;
  var dirty = false;
  var saveChain = Promise.resolve();
  var saveTimer = null;
  var libSaveTimer = null;
  var lastSig = '';
  var seenSeq = {};
  var polling = false;
  var opening = false;
  var openChain = Promise.resolve();

  var ui = {
    folderId: 'all',
    manageFolders: false
  };

  var bsEl = null, bodyEl = null, foldersEl = null, busyEl = null;
  var sheetEl = null, sheetMask = null, sheetTitleEl = null, sheetListEl = null;
  var modalMask = null, modalTitleEl = null, modalDescEl = null, modalInputEl = null, modalOkEl = null, modalCancelEl = null;
  var sheetHandler = null;
  var modalResolver = null;
  var modalMode = 'prompt';

  function normalizeLib(raw) {
    var out = { version: 1, folders: [], books: [], lastBookId: null };
    if (!raw || typeof raw !== 'object') return out;
    if (Array.isArray(raw.folders)) {
      out.folders = raw.folders.filter(function (f) { return f && f.id; }).map(function (f) {
        return { id: String(f.id), name: String(f.name || '未命名目录').slice(0, 40), createdAt: f.createdAt || Date.now() };
      });
    }
    var ids = {};
    if (Array.isArray(raw.books)) {
      raw.books.forEach(function (b) {
        if (!b || !b.id || ids[b.id]) return;
        ids[b.id] = 1;
        out.books.push({
          id: String(b.id),
          title: String(b.title || '未命名.pdf'),
          size: +b.size || 0,
          folderId: b.folderId ? String(b.folderId) : null,
          addedAt: +b.addedAt || Date.now(),
          lastOpenedAt: +b.lastOpenedAt || 0,
          lastPageNum: +b.lastPageNum || 1,
          pageCount: +b.pageCount || 0,
          noteCount: +b.noteCount || 0,
          source: typeof b.source === 'string' ? b.source : ''
        });
      });
    }
    // 清理无效目录引用
    var folderIds = {};
    out.folders.forEach(function (f) { folderIds[f.id] = 1; });
    out.books.forEach(function (b) {
      if (b.folderId && !folderIds[b.folderId]) b.folderId = null;
    });
    out.lastBookId = raw.lastBookId && ids[raw.lastBookId] ? String(raw.lastBookId) : null;
    return out;
  }

  function normalizeNote(n) {
    var note = Object.assign({}, n);
    if (typeof note.commentHtml !== 'string' || (!note.commentHtml && note.comment)) {
      note.commentHtml = note.comment ? esc(note.comment).replace(/\n/g, '<br>') : '';
    }
    if (!note.id) note.id = genId('note');
    if (note.parentId == null) note.parentId = null;
    if (!note.color) note.color = '#f59e0b';
    return note;
  }

  // ============================================================
  // 3. 自动保存 / 脏标记
  // ============================================================
  function snapshotData() {
    return { version: 2, updatedAt: Date.now(), notes: state.notes, doodles: state.doodles };
  }

  function stateSignature() {
    var sig = (state.notes ? state.notes.length : 0) + '|';
    if (state.notes) {
      for (var i = 0; i < state.notes.length; i++) {
        var n = state.notes[i];
        sig += n.id + ':' + (n.title || '') + ':' + ((n.commentHtml || '').length) + ':' +
          (n.imageDataUrl ? n.imageDataUrl.length : 0) + ':' + (n.parentId || '') + ':' +
          (n.collapsed ? 1 : 0) + ':' + (n.color || '') + ':' + (n.pageNum || 0) + ';';
      }
    }
    sig += '|';
    var doodles = state.doodles || {};
    var keys = Object.keys(doodles);
    for (var k = 0; k < keys.length; k++) {
      var strokes = doodles[keys[k]] || [];
      sig += keys[k] + ':' + strokes.length + ':';
      for (var s = 0; s < strokes.length; s++) {
        var st = strokes[s];
        sig += (st.points ? st.points.length : 0) + ',' + (st.color || '') + ',' + (st.sizeNorm || '') + ';';
      }
    }
    return sig;
  }

  function markDirty() {
    if (!currentBookId) return;
    dirty = true;
    if (saveTimer) return;
    saveTimer = setTimeout(function () {
      saveTimer = null;
      queueSave();
    }, 900);
  }

  function queueSave(opts) {
    opts = opts || {};
    var id = currentBookId;
    if (!id) return Promise.resolve(false);
    if (!dirty && !opts.force) return saveChain;
    dirty = false;
    var json;
    try {
      json = JSON.stringify(snapshotData());
    } catch (e) {
      dirty = true;
      return Promise.resolve(false);
    }
    saveChain = saveChain.catch(function () {}).then(function () {
      return Store.saveBookDataJson(id, json).then(function (ok) {
        if (!ok) dirty = true;
        var meta = lib.books.find(function (b) { return b.id === id; });
        if (meta) {
          var nc = state.notes ? state.notes.length : 0;
          var pc = state.pdfDoc ? state.pdfDoc.numPages : (meta.pageCount || 0);
          var changed = false;
          if (meta.noteCount !== nc) { meta.noteCount = nc; changed = true; }
          if (meta.pageCount !== pc) { meta.pageCount = pc; changed = true; }
          if (changed) { saveLibrarySoon(); renderBookshelf(); }
        }
        return ok;
      });
    });
    return saveChain;
  }

  function flushNow(opts) {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    if (!currentBookId) return Promise.resolve(true);
    return (dirty || (opts && opts.force)) ? queueSave(opts) : saveChain;
  }

  // 页面隐藏 / 关闭时的同步兜底（原生可同步写文件，浏览器退化为异步 IndexedDB）
  function flushOnHide() {
    if (!currentBookId || !dirty) return;
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    dirty = false;
    var json;
    try { json = JSON.stringify(snapshotData()); } catch (e) { dirty = true; return; }
    var r = Store.saveBookDataSyncJson(currentBookId, json);
    if (r === null) {
      Store.saveBookDataJson(currentBookId, json).then(function (ok) { if (!ok) dirty = true; });
    } else if (!r) {
      dirty = true;
    }
  }

  function saveLibrarySoon() {
    if (libSaveTimer) return;
    libSaveTimer = setTimeout(function () {
      libSaveTimer = null;
      saveLibraryNow();
    }, 450);
  }

  function saveLibraryNow() {
    if (libSaveTimer) { clearTimeout(libSaveTimer); libSaveTimer = null; }
    return Store.saveLibraryJson(JSON.stringify(lib));
  }

  function startPoller() {
    if (polling) return;
    polling = true;
    setInterval(function () {
      if (!currentBookId || opening) return;
      var sig = stateSignature();
      if (sig !== lastSig) {
        lastSig = sig;
        markDirty();
      }
    }, 1000);
  }

  // ============================================================
  // 4. 弹窗 / 面板基础组件
  // ============================================================
  function showBusy(text) {
    if (!busyEl) return;
    busyEl.innerHTML = '<span class="bs-spinner"></span><span>' + esc(text || '处理中…') + '</span>';
    busyEl.classList.add('show');
  }

  function hideBusy() {
    if (busyEl) busyEl.classList.remove('show');
  }

  function showSheet(title, items, handler) {
    sheetTitleEl.textContent = title || '';
    sheetListEl.innerHTML = items.map(function (it) {
      return '<button class="bs-sheet-item' + (it.danger ? ' danger' : '') + (it.cancel ? ' cancel' : '') + '" data-act="' + esc(it.act) + '">' +
        '<span class="ico">' + (it.icon || '') + '</span><span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(it.label) + '</span>' + (it.right || '') +
        '</button>';
    }).join('');
    sheetHandler = handler || null;
    sheetMask.classList.add('open');
    sheetEl.classList.add('open');
  }

  function hideSheet() {
    if (!sheetEl) return;
    sheetMask.classList.remove('open');
    sheetEl.classList.remove('open');
    sheetHandler = null;
  }

  function isSheetOpen() {
    return !!(sheetEl && sheetEl.classList.contains('open'));
  }

  function showModal(opts) {
    return new Promise(function (resolve) {
      modalResolver = resolve;
      modalMode = opts.mode || 'prompt';
      modalTitleEl.textContent = opts.title || '';
      modalDescEl.textContent = opts.desc || '';
      modalDescEl.style.display = opts.desc ? '' : 'none';
      modalInputEl.parentNode.style.display = modalMode === 'prompt' ? '' : 'none';
      modalInputEl.value = opts.value || '';
      modalInputEl.placeholder = opts.placeholder || '';
      modalOkEl.textContent = opts.okText || '确定';
      modalOkEl.className = opts.danger ? 'danger' : 'primary';
      modalCancelEl.textContent = opts.cancelText || '取消';
      modalMask.classList.add('open');
      if (modalMode === 'prompt') {
        setTimeout(function () {
          try { modalInputEl.focus(); modalInputEl.select(); } catch (e) {}
        }, 60);
      }
    });
  }

  function closeModal(result) {
    if (!modalMask) return;
    modalMask.classList.remove('open');
    var r = modalResolver;
    modalResolver = null;
    if (r) r(result);
  }

  // ============================================================
  // 5. 书架渲染
  // ============================================================
  function sortedBooks() {
    return lib.books.slice().sort(function (a, b) {
      return (b.lastOpenedAt || b.addedAt || 0) - (a.lastOpenedAt || a.addedAt || 0);
    });
  }

  function booksInFolder(filter) {
    if (filter === 'all') return sortedBooks();
    if (filter === 'none') return sortedBooks().filter(function (b) { return !b.folderId; });
    return sortedBooks().filter(function (b) { return b.folderId === filter; });
  }

  function folderCounts() {
    var counts = { all: lib.books.length, none: 0 };
    lib.folders.forEach(function (f) { counts[f.id] = 0; });
    lib.books.forEach(function (b) {
      if (b.folderId && counts[b.folderId] !== undefined) counts[b.folderId]++;
      else counts.none++;
    });
    return counts;
  }

  function renderFolders() {
    var counts = folderCounts();
    var html = '<button class="bs-chip' + (ui.folderId === 'all' ? ' active' : '') + '" data-folder="all">全部<em>' + counts.all + '</em></button>';
    if (lib.folders.length > 0 && counts.none > 0) {
      html += '<button class="bs-chip' + (ui.folderId === 'none' ? ' active' : '') + '" data-folder="none">未分类<em>' + counts.none + '</em></button>';
    }
    lib.folders.forEach(function (f) {
      var active = ui.folderId === f.id ? ' active' : '';
      var editIco = '<span class="bs-chip-edit" style="display:' + (ui.manageFolders ? 'inline-flex' : 'none') + '">' + ICON.edit + '</span>';
      html += '<button class="bs-chip' + active + '" data-folder="' + esc(f.id) + '">' + editIco + '<span class="bs-folder-dot">' + ICON.folder + '</span>' + esc(f.name) + '<em>' + (counts[f.id] || 0) + '</em></button>';
    });
    html += '<button class="bs-chip bs-chip-add" data-folder="__new">＋ 新建目录</button>';
    if (lib.folders.length > 0) {
      html += '<button class="bs-chip bs-chip-manage' + (ui.manageFolders ? ' active' : '') + '" data-folder="__manage">' + (ui.manageFolders ? '完成' : '管理目录') + '</button>';
    }
    foldersEl.innerHTML = html;
  }

  function renderBooks() {
    var list = booksInFolder(ui.folderId);
    if (list.length === 0) {
      var inFolder = ui.folderId !== 'all' && ui.folderId !== 'none';
      var folder = inFolder ? lib.folders.find(function (f) { return f.id === ui.folderId; }) : null;
      bodyEl.innerHTML = '<div class="bs-empty">' +
        '<div class="bs-empty-icon">' + ICON.shelf + '</div>' +
        '<h3>' + (lib.books.length === 0 ? '书架还是空的' : (folder ? '「' + esc(folder.name) + '」里还没有书' : '这个分类下还没有书')) + '</h3>' +
        '<p>导入本地 PDF 后，每本书的摘录、脑图与涂鸦都会单独保存，下次打开自动恢复。</p>' +
        '<button class="bs-empty-btn" id="bsEmptyImport">导入 PDF</button>' +
        '</div>';
      var btn = document.getElementById('bsEmptyImport');
      if (btn) btn.addEventListener('click', importPdfs);
      return;
    }
    bodyEl.innerHTML = '<div class="bs-list">' + list.map(function (book) {
      var isCurrent = currentBookId === book.id;
      return '<div class="bs-book' + (isCurrent ? ' current' : '') + '" data-book-id="' + esc(book.id) + '">' +
        '<span class="bs-book-name">' + esc(book.title) + '</span>' +
        '<button class="bs-book-more" data-more="' + esc(book.id) + '" aria-label="更多操作">' + ICON.more + '</button>' +
      '</div>';
    }).join('') + '</div>';
  }

  function renderBookshelf() {
    if (!bsEl) return;
    renderFolders();
    renderBooks();
    var countEl = document.getElementById('bsCount');
    if (countEl) {
      var text = lib.books.length + ' 本';
      if (lib.folders.length) text += ' · ' + lib.folders.length + ' 个目录';
      countEl.textContent = text;
    }
  }

  // ============================================================
  // 6. 目录 / 书籍操作
  // ============================================================
  function promptNewFolder() {
    return showModal({
      title: '新建目录',
      placeholder: '目录名称，例如：考研 / 专业课',
      value: '',
      okText: '创建'
    }).then(function (name) {
      if (!name) return null;
      name = String(name).trim().slice(0, 30);
      if (!name) return null;
      var exists = lib.folders.find(function (f) { return f.name === name; });
      if (exists) { showToast('已存在同名目录'); return exists; }
      var folder = { id: genId('f'), name: name, createdAt: Date.now() };
      lib.folders.push(folder);
      saveLibrarySoon();
      return folder;
    });
  }

  function createFolder() {
    promptNewFolder().then(function (folder) {
      if (!folder) return;
      ui.folderId = folder.id;
      saveLibrarySoon();
      renderBookshelf();
      showToast('已创建目录「' + folder.name + '」');
    });
  }

  function openFolderSheet(folderId) {
    var folder = lib.folders.find(function (f) { return f.id === folderId; });
    if (!folder) return;
    showSheet('目录 · ' + folder.name, [
      { act: 'rename', label: '重命名目录', icon: ICON.edit },
      { act: 'delete', label: '删除目录（书籍移到未分类）', icon: ICON.trash, danger: true },
      { act: 'cancel', label: '取消', cancel: true }
    ], function (act) {
      if (act === 'rename') {
        showModal({ title: '重命名目录', value: folder.name, okText: '保存' }).then(function (name) {
          if (!name) return;
          folder.name = String(name).trim().slice(0, 30) || folder.name;
          saveLibrarySoon();
          renderBookshelf();
        });
      } else if (act === 'delete') {
        showModal({
          mode: 'confirm',
          title: '删除目录「' + folder.name + '」？',
          desc: '目录里的 ' + folderCounts()[folder.id] + ' 本书不会被删除，会移到「未分类」。',
          okText: '删除目录',
          danger: true
        }).then(function (ok) {
          if (!ok) return;
          lib.books.forEach(function (b) { if (b.folderId === folder.id) b.folderId = null; });
          lib.folders = lib.folders.filter(function (f) { return f.id !== folder.id; });
          if (ui.folderId === folder.id) ui.folderId = 'all';
          saveLibrarySoon();
          renderBookshelf();
          showToast('已删除目录');
        });
      }
    });
  }

  function openBookSheet(bookId) {
    var book = lib.books.find(function (b) { return b.id === bookId; });
    if (!book) return;
    showSheet(book.title, [
      { act: 'open', label: '打开阅读', icon: ICON.book },
      { act: 'rename', label: '重命名', icon: ICON.edit },
      { act: 'move', label: '移动到目录', icon: ICON.move },
      { act: 'delete', label: '删除书籍', icon: ICON.trash, danger: true },
      { act: 'cancel', label: '取消', cancel: true }
    ], function (act) {
      if (act === 'open') openBook(book.id);
      else if (act === 'rename') {
        showModal({ title: '重命名书籍', value: book.title, okText: '保存' }).then(function (name) {
          if (!name) return;
          var v = String(name).trim().slice(0, 80) || book.title;
          if (!/\.pdf$/i.test(v)) v += '.pdf';
          book.title = v;
          if (currentBookId === book.id) {
            state.fileName = v;
            try { document.title = v.replace(/\.pdf$/i, '') + ' - MarginNote'; } catch (e) {}
            try { document.dispatchEvent(new Event('mn:header')); } catch (e) {}
          }
          saveLibrarySoon();
          renderBookshelf();
        });
      } else if (act === 'move') {
        openMoveSheet(book);
      } else if (act === 'delete') {
        deleteBook(book.id);
      }
    });
  }

  function openMoveSheet(book) {
    var items = [{ act: 'to:', label: '未分类', icon: ICON.folder, right: !book.folderId ? '<span class="bs-move-check">当前</span>' : '' }];
    lib.folders.forEach(function (f) {
      items.push({
        act: 'to:' + f.id,
        label: f.name,
        icon: ICON.folder,
        right: book.folderId === f.id ? '<span class="bs-move-check">当前</span>' : ''
      });
    });
    items.push({ act: 'new', label: '新建目录并移入…', icon: ICON.folderPlus });
    items.push({ act: 'cancel', label: '取消', cancel: true });
    showSheet('移动《' + book.title + '》到', items, function (act) {
      if (act === 'new') {
        promptNewFolder().then(function (folder) {
          if (!folder) return;
          book.folderId = folder.id;
          saveLibrarySoon();
          renderBookshelf();
          showToast('已移动到「' + folder.name + '」');
        });
      } else if (act.indexOf('to:') === 0) {
        var fid = act.slice(3) || null;
        book.folderId = fid;
        saveLibrarySoon();
        renderBookshelf();
        var f = fid ? lib.folders.find(function (x) { return x.id === fid; }) : null;
        showToast(f ? '已移动到「' + f.name + '」' : '已移到未分类');
      }
    });
  }

  function deleteBook(bookId) {
    var book = lib.books.find(function (b) { return b.id === bookId; });
    if (!book) return Promise.resolve();
    return showModal({
      mode: 'confirm',
      title: '删除《' + book.title + '》？',
      desc: '该书的 PDF 文件、摘录卡片、脑图与涂鸦数据都会被删除，无法恢复。',
      okText: '删除',
      danger: true
    }).then(function (ok) {
      if (!ok) return;
      var wasCurrent = currentBookId === bookId;
      if (wasCurrent) {
        flushSyncCancel();
        currentBookId = null;
        dirty = false;
        state.bookId = null;
      }
      return Store.deleteBookFiles(bookId).then(function () {
        lib.books = lib.books.filter(function (b) { return b.id !== bookId; });
        if (lib.lastBookId === bookId) lib.lastBookId = null;
        if (wasCurrent) {
          resetViewerForNewDoc();
          try { window.refreshAllViews(); } catch (e) {}
          try { document.dispatchEvent(new Event('mn:bookclosed')); } catch (e) {}
        }
        renderBookshelf();
        return saveLibraryNow().then(function () {
          showToast('已删除《' + book.title + '》');
        });
      });
    });
  }

  // ============================================================
  // 6.5 桌面版专属：空态按钮 / 拖拽导入
  // ============================================================
  function mountDesktopEmptyActions() {
    if (!desktop) return;
    var hint = document.getElementById('pdfEmptyHint');
    if (!hint || hint.querySelector('.bs-desk-actions')) return;
    var wrap = document.createElement('div');
    wrap.className = 'bs-desk-actions';
    wrap.innerHTML = '<button type="button" class="bs-desk-primary" id="bsDeskOpen">打开书架</button>' +
      '<button type="button" id="bsDeskDemo">载入示例 PDF</button>';
    hint.appendChild(wrap);
    wrap.querySelector('#bsDeskOpen').addEventListener('click', openBookshelf);
    wrap.querySelector('#bsDeskDemo').addEventListener('click', function () {
      if (window.loadDemoPdf) window.loadDemoPdf();
    });
  }

  function importFilesAndOpen(files, folderId) {
    if (!files || !files.length) return;
    showBusy('正在导入 ' + files.length + ' 个 PDF…');
    Store.importBrowserFiles(files).then(function (books) {
      hideBusy();
      if (!books.length) { showToast('未找到有效的 PDF 文件'); return; }
      var folder = folderId && lib.folders.some(function (f) { return f.id === folderId; }) ? folderId : null;
      return handleImportEvents([{ seq: genId('ev'), folderId: folderId, books: books, open: books.length === 1, dedupe: false }]);
    }).catch(function (err) {
      hideBusy();
      showToast('导入失败：' + (err && err.message ? err.message : err));
    });
  }

  function mountDropImport() {
    if (!desktop) return;
    function hasFiles(e) {
      var dt = e.dataTransfer;
      if (!dt) return false;
      var types = dt.types || [];
      for (var i = 0; i < types.length; i++) if (types[i] === 'Files') return true;
      return false;
    }
    // 浏览器拿不到拖入文件的原始路径，无法只存引用：拦截并引导用「导入 PDF」按钮
    window.addEventListener('dragover', function (e) {
      if (hasFiles(e)) e.preventDefault();
    });
    window.addEventListener('drop', function (e) {
      if (!hasFiles(e)) return;
      var files = Array.prototype.filter.call(e.dataTransfer.files || [], isPdfFile);
      if (!files.length) return; // 图片等交给页面原有的拖入逻辑
      e.preventDefault();
      e.stopPropagation();
      showToast('桌面版只登记原文件引用：请点书架里的「导入 PDF」选择文件', 3600);
    });
  }

  function flushSyncCancel() {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    dirty = false;
  }

  // ============================================================
  // 7. 导入 PDF
  // ============================================================
  function currentFolderForImport() {
    var f = ui.folderId;
    if (f === 'all' || f === 'none') return '';
    return lib.folders.some(function (x) { return x.id === f; }) ? f : '';
  }

  function importPdfs() {
    var folderId = currentFolderForImport();
    if (native) {
      try {
        AndroidApp.importPdfs(folderId);
      } catch (e) {
        showToast('无法打开文件选择器');
      }
      return;
    }
    if (desktop) { deskPickAndImport(folderId); return; }
    var inp = document.getElementById('libPdfInput');
    if (!inp) return;
    inp.dataset.folderId = folderId;
    inp.value = '';
    inp.click();
  }

  function handleBrowserPicked(event) {
    var files = Array.from(event.target.files || []);
    var folderId = event.target.dataset.folderId || '';
    event.target.value = '';
    if (!files.length) return;
    importFilesAndOpen(files, folderId);
  }

  function handleImportEvents(events) {
    if (!Array.isArray(events)) events = [events];
    var added = 0;
    var openId = null;
    var chain = Promise.resolve();
    events.forEach(function (ev) {
      if (!ev) return;
      if (ev.seq != null) {
        if (seenSeq[ev.seq]) return;
        seenSeq[ev.seq] = 1;
      }
      var folderId = ev.folderId && lib.folders.some(function (f) { return f.id === ev.folderId; }) ? ev.folderId : null;
      var books = Array.isArray(ev.books) ? ev.books : [];
      books.forEach(function (b) {
        if (!b || !b.id) return;
        if (lib.books.some(function (x) { return x.id === b.id; })) return;
        if (ev.dedupe) {
          var dup = lib.books.find(function (x) { return x.title === (b.title || '未命名.pdf') && x.size === (+b.size || 0); });
          if (dup) {
            if (native) { chain = chain.then(function () { try { AndroidApp.deleteBookFiles(b.id); } catch (e) {} return true; }); }
            if (ev.open) openId = dup.id;
            return;
          }
        }
        lib.books.push({
          id: String(b.id),
          title: String(b.title || '未命名.pdf'),
          size: +b.size || 0,
          folderId: folderId,
          addedAt: Date.now(),
          lastOpenedAt: 0,
          lastPageNum: 1,
          pageCount: 0,
          noteCount: 0,
          source: typeof b.source === 'string' ? b.source : ''
        });
        added++;
        if (ev.open) openId = b.id;
      });
    });
    // 通知原生这些事件已处理（原生保留事件直到收到确认，避免页面未就绪时丢事件）
    var maxSeq = 0;
    events.forEach(function (ev) { if (ev && ev.seq != null && +ev.seq > maxSeq) maxSeq = +ev.seq; });
    if (native && maxSeq > 0 && window.AndroidApp.ackPendingImports) {
      try { AndroidApp.ackPendingImports(maxSeq); } catch (e) {}
    }
    return chain.then(function () {
      if (added > 0) return saveLibraryNow();
      return null;
    }).then(function () {
      renderBookshelf();
      if (added > 0) showToast(added === 1 ? '已导入 1 本到书架' : '已导入 ' + added + ' 本到书架', 1800);
      if (openId) return openBook(openId, { auto: true });
    });
  }

  // ============================================================
  // 8. 打开书籍 / 恢复对应数据
  // ============================================================
  function resetViewerForNewDoc() {
    try {
      if (state.activeBlobUrl) {
        URL.revokeObjectURL(state.activeBlobUrl);
        state.activeBlobUrl = null;
      }
    } catch (e) {}
    if (state.pdfDoc) {
      try { state.pdfDoc.destroy(); } catch (e) {}
      state.pdfDoc = null;
    }
    state.notes = [];
    state.doodles = {};
    state.selectedNoteId = null;
    state.inspectorOpen = false;
    state.contextNoteId = null;
    state.pageMetrics = [];
    state.activePageRange = { startIdx: 0, endIdx: -1 };
    state.fitWidthMode = true;
    state.scale = 1;
    state.mmTransform = { x: 60, y: 60, scale: 1 };
    var cont = document.getElementById('pdfScrollContainer');
    if (cont) {
      cont.innerHTML = '<div class="empty-placeholder" id="pdfEmptyHint">' +
        '<h3>支持 1GB / 1000+ 页超大 PDF 流式懒加载</h3>' +
        '<p>从书架导入并打开 PDF 后，这里会显示文档；每本书的摘录、脑图与涂鸦都会自动保存并随书同步。</p>' +
        '</div>';
    }
    var title = document.getElementById('pdfDocTitle');
    if (title) title.textContent = '未加载文档';
    var count = document.getElementById('cardCount');
    if (count) count.textContent = '0';
    var total = document.getElementById('totalPagesLabel');
    if (total) total.textContent = '/ 0';
    var zoom = document.getElementById('zoomLabel');
    if (zoom) zoom.textContent = '100%';
    try { document.title = 'MarginNote'; } catch (e) {}
    try { document.dispatchEvent(new Event('mn:emptyhint')); } catch (e) {}
  }

  function openBook(bookId, opts) {
    openChain = openChain.catch(function () {}).then(function () {
      return doOpenBook(bookId, opts);
    });
    return openChain;
  }

  function doOpenBook(bookId, opts) {
    opts = opts || {};
    var book = lib.books.find(function (b) { return b.id === bookId; });
    if (!book) {
      showToast('书籍不存在或已被删除');
      return Promise.resolve();
    }
    opening = true;
    showBusy('正在打开《' + book.title + '》…');

    return flushNow().catch(function () {}).then(function () {
      return Store.getPdfUrl(book);
    }).then(function (url) {
      if (!url) throw new Error('找不到 PDF 文件');
      resetViewerForNewDoc();
      if (!native && url.indexOf('blob:') === 0) state.activeBlobUrl = url;
      currentBookId = book.id;
      state.bookId = book.id;
      dirty = false;
      lastSig = '';
      state.fileName = book.title;
      try { document.title = book.title.replace(/\.pdf$/i, '') + ' - MarginNote'; } catch (e) {}
      return loadPdfSource({ url: url }, book.title);
    }).then(function () {
      return Store.loadBookDataJson(book.id);
    }).then(function (text) {
      var data = null;
      if (text) {
        try { data = JSON.parse(text); } catch (e) { data = null; }
      }
      if (data && typeof data === 'object') {
        state.notes = Array.isArray(data.notes) ? data.notes.map(normalizeNote) : [];
        state.doodles = (data.doodles && typeof data.doodles === 'object') ? data.doodles : {};
      }
      state.selectedNoteId = null;
      state.inspectorOpen = false;
      state.contextNoteId = null;
      lastSig = stateSignature();
      book.lastOpenedAt = Date.now();
      if (state.pdfDoc) book.pageCount = state.pdfDoc.numPages;
      book.noteCount = state.notes.length;
      lib.lastBookId = book.id;
      if (window.refreshAllViews) window.refreshAllViews();
      saveLibrarySoon();
      // 恢复上次阅读页
      var targetPage = Math.max(1, Math.min(book.pageCount || 1, book.lastPageNum || 1));
      if (targetPage > 1) {
        setTimeout(function () {
          try { jumpToPageNumber(targetPage); } catch (e) {}
        }, 280);
      }
      hideBusy();
      opening = false;
      closeBookshelf();
      renderBookshelf();
      try { document.dispatchEvent(new Event('mn:bookopened')); } catch (e) {}
    }).catch(function (err) {
      hideBusy();
      opening = false;
      // 若旧文档仍在显示（例如新书的原文件缺失导致没走到 reset），保留旧书的上下文，别让后续编辑丢失归属
      if (!state.pdfDoc) {
        currentBookId = null;
        state.bookId = null;
      }
      showToast('打开失败：' + (err && err.message ? err.message : err), 3200);
    });
  }

  // 记录当前阅读页到书架元数据（小文件、单独保存）
  var pageSaveTimer = null;
  function currentVisiblePage() {
    var cont = document.getElementById('pdfScrollContainer');
    if (!cont || !state.pageMetrics || !state.pageMetrics.length) return 1;
    var probe = cont.scrollTop + Math.min(cont.clientHeight * 0.35, 260);
    var page = 1;
    for (var i = 0; i < state.pageMetrics.length; i++) {
      var m = state.pageMetrics[i];
      if (!m || !m.wrapper) continue;
      if (m.wrapper.offsetTop <= probe) page = m.pageNum;
      else break;
    }
    return page;
  }

  function onViewerScroll() {
    if (!currentBookId || opening) return;
    if (pageSaveTimer) clearTimeout(pageSaveTimer);
    pageSaveTimer = setTimeout(function () {
      pageSaveTimer = null;
      if (!currentBookId) return;
      var p = currentVisiblePage();
      var book = lib.books.find(function (b) { return b.id === currentBookId; });
      if (book && book.lastPageNum !== p) {
        book.lastPageNum = p;
        saveLibrarySoon();
      }
    }, 320);
  }

  // ============================================================
  // 9. 书架开关 / 返回键
  // ============================================================
  function openBookshelf() {
    try {
      var backdrop = document.getElementById('mBackdrop');
      if (backdrop) backdrop.click();
    } catch (e) {}
    closeModal(null);
    hideSheet();
    if (ui.manageFolders) { ui.manageFolders = false; bsEl.classList.remove('folder-manage'); }
    renderBookshelf();
    bsEl.classList.add('open');
  }

  function closeBookshelf() {
    if (!bsEl) return;
    hideSheet();
    if (ui.manageFolders) { ui.manageFolders = false; bsEl.classList.remove('folder-manage'); }
    bsEl.classList.remove('open');
    renderBookshelf();
  }

  function isBookshelfOpen() {
    return !!(bsEl && bsEl.classList.contains('open'));
  }

  function handleBack() {
    if (modalMask && modalMask.classList.contains('open')) { closeModal(false); return true; }
    if (isSheetOpen()) { hideSheet(); return true; }
    if (isBookshelfOpen()) { closeBookshelf(); return true; }
    return false;
  }

  // ============================================================
  // 10. 构建 DOM 与事件绑定
  // ============================================================
  function buildDom() {
    bsEl = document.createElement('div');
    bsEl.id = 'bookshelf';
    bsEl.innerHTML =
      '<div class="bs-inner">' +
        '<header class="bs-head">' +
          '<button class="bs-head-btn" id="bsClose" type="button" aria-label="返回">' + ICON.back + '</button>' +
          '<div class="bs-head-title">书架<small id="bsCount"></small></div>' +
          '<button class="bs-head-btn" id="bsNewFolder" type="button">' + ICON.folderPlus + '目录</button>' +
          '<button class="bs-head-btn primary" id="bsImport" type="button">' + ICON.upload + '导入 PDF</button>' +
        '</header>' +
        '<div class="bs-folders" id="bsFolders"></div>' +
        '<div class="bs-body" id="bsBody"></div>' +
      '</div>' +
      '<div class="bs-sheet-mask" id="bsSheetMask"></div>' +
      '<div class="bs-sheet" id="bsSheet">' +
        '<div class="bs-sheet-handle"></div>' +
        '<div class="bs-sheet-title" id="bsSheetTitle"></div>' +
        '<div id="bsSheetList"></div>' +
      '</div>' +
      '<div class="bs-modal-mask" id="bsModalMask">' +
        '<div class="bs-modal">' +
          '<div class="bs-modal-title" id="bsModalTitle"></div>' +
          '<div class="bs-modal-desc" id="bsModalDesc"></div>' +
          '<div><input class="bs-modal-input" id="bsModalInput" type="text" maxlength="80" autocomplete="off" /></div>' +
          '<div class="bs-modal-actions">' +
            '<button type="button" id="bsModalCancel">取消</button>' +
            '<button type="button" id="bsModalOk" class="primary">确定</button>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div class="bs-busy" id="bsBusy"></div>' +
      '<input type="file" id="libPdfInput" accept="application/pdf,.pdf" multiple style="display:none" />';
    document.body.appendChild(bsEl);

    bodyEl = document.getElementById('bsBody');
    foldersEl = document.getElementById('bsFolders');
    busyEl = document.getElementById('bsBusy');
    sheetEl = document.getElementById('bsSheet');
    sheetMask = document.getElementById('bsSheetMask');
    sheetTitleEl = document.getElementById('bsSheetTitle');
    sheetListEl = document.getElementById('bsSheetList');
    modalMask = document.getElementById('bsModalMask');
    modalTitleEl = document.getElementById('bsModalTitle');
    modalDescEl = document.getElementById('bsModalDesc');
    modalInputEl = document.getElementById('bsModalInput');
    modalOkEl = document.getElementById('bsModalOk');
    modalCancelEl = document.getElementById('bsModalCancel');

    document.getElementById('bsClose').addEventListener('click', closeBookshelf);
    document.getElementById('bsNewFolder').addEventListener('click', createFolder);
    document.getElementById('bsImport').addEventListener('click', importPdfs);
    document.getElementById('libPdfInput').addEventListener('change', handleBrowserPicked);

    foldersEl.addEventListener('click', function (e) {
      var chip = e.target.closest('.bs-chip');
      if (!chip) return;
      var f = chip.dataset.folder;
      if (f === '__new') { createFolder(); return; }
      if (f === '__manage') {
        ui.manageFolders = !ui.manageFolders;
        bsEl.classList.toggle('folder-manage', ui.manageFolders);
        renderBookshelf();
        return;
      }
      if (ui.manageFolders && f !== 'all' && f !== 'none') {
        openFolderSheet(f);
        return;
      }
      ui.folderId = f;
      renderBookshelf();
      bodyEl.scrollTop = 0;
    });

    bodyEl.addEventListener('click', function (e) {
      var more = e.target.closest('.bs-book-more');
      if (more) {
        e.stopPropagation();
        openBookSheet(more.dataset.more);
        return;
      }
      var card = e.target.closest('.bs-book');
      if (card) openBook(card.dataset.bookId);
    });

    sheetListEl.addEventListener('click', function (e) {
      var btn = e.target.closest('.bs-sheet-item');
      if (!btn) return;
      var act = btn.dataset.act;
      var handler = sheetHandler;
      hideSheet();
      if (handler) handler(act);
    });

    sheetMask.addEventListener('click', hideSheet);

    modalCancelEl.addEventListener('click', function () { closeModal(modalMode === 'prompt' ? null : false); });
    modalMask.addEventListener('click', function (e) {
      if (e.target === modalMask) closeModal(modalMode === 'prompt' ? null : false);
    });
    modalOkEl.addEventListener('click', submitModal);
    modalInputEl.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); submitModal(); }
    });
  }

  function submitModal() {
    if (modalMode === 'prompt') {
      var v = String(modalInputEl.value || '').trim();
      if (!v) { try { modalInputEl.focus(); } catch (e) {} return; }
      closeModal(v);
    } else {
      closeModal(true);
    }
  }

  // 桌面顶栏接入「书架」入口
  function hookDesktopHeader() {
    var openBtn = document.querySelector('header.topbar button.primary');
    if (openBtn) {
      openBtn.textContent = '书架';
      openBtn.onclick = function () { openBookshelf(); };
    }
    // 移动端宽度下原生隐藏了原顶栏，不需要额外按钮
  }

  // ============================================================
  // 11. 包装原版函数：自动保存 + 插图/示例入口
  // ============================================================
  function wrapOriginalFunctions() {
    if (typeof window.syncNoteRichContent === 'function') {
      var _sync = window.syncNoteRichContent;
      window.syncNoteRichContent = function (note, html, sourceEditor) {
        _sync(note, html, sourceEditor);
        markDirty();
      };
    }
    if (typeof window.updateSelectedNodeField === 'function') {
      var _field = window.updateSelectedNodeField;
      window.updateSelectedNodeField = function (field, value) {
        _field(field, value);
        markDirty();
      };
    }
    if (typeof window.loadDemoPdf === 'function') {
      var _demo = window.loadDemoPdf;
      window.loadDemoPdf = async function () {
        await flushNow().catch(function () {});
        resetViewerForNewDoc();
        currentBookId = null;
        state.bookId = null;
        dirty = false;
        lastSig = '';
        closeBookshelf();
        var r = await _demo();
        try { document.dispatchEvent(new Event('mn:bookopened')); } catch (e) {}
        return r;
      };
    }
    if (typeof window.handlePdfUpload === 'function') {
      window.handlePdfUpload = function (event) {
        // 桌面版只登记原文件引用：统一走本地服务的系统文件选择框
        if (desktop) {
          if (event && event.target) event.target.value = '';
          deskPickAndImport('');
          return;
        }
        // 浏览器环境：文件输入同样进入书架，便于数据随书同步；原生端统一走书架导入
        if (native) { if (event && event.target) event.target.value = ''; return; }
        var files = Array.from((event.target && event.target.files) || []);
        if (!files.length) return;
        event.target.value = '';
        Store.importBrowserFiles(files).then(function (books) {
          if (!books.length) { showToast('未找到有效的 PDF 文件'); return; }
          handleImportEvents([{ seq: genId('ev'), folderId: '', books: books, open: books.length === 1, dedupe: false }]);
        });
      };
    }
  }

  // 桌面版：命令行 / 文件关联传入的 ?open=<id>&title=&size=，补一条书架记录并打开
  function openFromQuery() {
    if (!desktop) return false;
    var q;
    try { q = new URLSearchParams(window.location.search); } catch (e) { return false; }
    var id = q.get('open');
    if (!id) return false;
    // 处理一次后从地址栏移除，之后刷新走正常的「恢复上次阅读」逻辑
    try {
      if (window.history && history.replaceState) history.replaceState(null, '', window.location.pathname);
    } catch (e) {}
    var ready = Promise.resolve();
    if (!lib.books.some(function (b) { return b.id === id; })) {
      lib.books.push({
        id: id,
        title: q.get('title') || '未命名.pdf',
        size: parseInt(q.get('size') || '0', 10) || 0,
        folderId: null,
        addedAt: Date.now(),
        lastOpenedAt: 0,
        lastPageNum: 1,
        pageCount: 0,
        noteCount: 0,
        source: q.get('source') || ''
      });
      // 等 library.json 落盘后再打开：本地服务要靠它按 id 查原文件路径
      ready = Promise.resolve(saveLibraryNow());
      renderBookshelf();
    }
    ready.then(function () {
      setTimeout(function () {
        if (!state.pdfDoc && !opening) openBook(id, { auto: true });
      }, 60);
    });
    return true;
  }

  // ============================================================
  // 12. 初始化
  // ============================================================
  function init() {
    buildDom();
    hookDesktopHeader();
    wrapOriginalFunctions();
    startPoller();

    mountDesktopEmptyActions();
    mountDropImport();
    document.addEventListener('mn:emptyhint', mountDesktopEmptyActions);

    // 滚动记录当前页
    var cont = document.getElementById('pdfScrollContainer');
    if (cont) cont.addEventListener('scroll', onViewerScroll, { passive: true });

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) flushOnHide();
    });
    window.addEventListener('pagehide', flushOnHide);
    window.addEventListener('beforeunload', flushOnHide);

    // 从系统文件管理器「打开方式」或书架导入的书籍事件
    window.__native = window.__native || {};
    window.__native.onBooksImported = function (events) {
      handleImportEvents(events);
    };
    window.__native.onBookshelfBack = function () {
      return handleBack();
    };

    // 读取截图翻译引擎设置（谷歌 / 百度 / 有道）
    if (typeof loadTranslateEngine === 'function') {
      try { loadTranslateEngine(); } catch (e) {}
    }

    Store.loadLibrary().then(function (raw) {
      lib = normalizeLib(raw);
      renderBookshelf();
      // 原生端可能已积压了待处理的导入事件（例如冷启动时从文件管理器打开 PDF）
      if (native && window.AndroidApp.takePendingImports) {
        try {
          var pending = AndroidApp.takePendingImports();
          if (pending) {
            var arr = JSON.parse(pending);
            if (arr && arr.length) handleImportEvents(arr);
          }
        } catch (e) {}
      }
      if (openFromQuery()) {
        // 命令行 / 文件关联指定的书已在 openFromQuery 里安排打开
      } else if (lib.lastBookId && lib.books.some(function (b) { return b.id === lib.lastBookId; })) {
        // 恢复上次阅读的书籍（等待移动端外壳完成布局换算）
        setTimeout(function () {
          if (!state.pdfDoc && !opening) openBook(lib.lastBookId, { auto: true });
        }, 160);
      } else if (desktop) {
        // 桌面版：没有可恢复的书时直接展示书架（首次启动 / 刚删完）
        setTimeout(function () {
          if (!state.pdfDoc && !opening) openBookshelf();
        }, 120);
      }
    }).catch(function (err) {
      renderBookshelf();
      if (window.console) console.warn('[bookshelf] init failed', err);
    });
  }

  // ============================================================
  // 对外接口
  // ============================================================
  window.MNLibrary = {
    openBookshelf: openBookshelf,
    closeBookshelf: closeBookshelf,
    isBookshelfOpen: isBookshelfOpen,
    importPdfs: importPdfs,
    openBook: openBook,
    handleBack: handleBack,
    flush: function () { return flushNow({ force: true }); },
    flushOnHide: flushOnHide,
    markDirty: markDirty,
    onBooksImported: handleImportEvents,
    isNative: function () { return native; },
    // 供调试 / 自动化测试读取
    _state: function () {
      return {
        lib: JSON.parse(JSON.stringify(lib)),
        currentBookId: currentBookId,
        folderId: ui.folderId,
        dirty: dirty,
        opening: opening,
        native: native,
        desktop: desktop
      };
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
