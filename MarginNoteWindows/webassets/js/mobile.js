/* ============================================================
   MarginNote Lite —— Android 端交互适配层
   1) blob 下载拦截 → 交给原生保存到「下载/MarginNote」
   2) 移动端外壳（顶栏 / 模式条 / 底部标签 / 底部抽屉）
   3) 触屏手势：圈选长按拖拽、涂鸦/橡皮即时绘制、脑图拖拽与双指缩放、PDF 双指缩放
   ============================================================ */
(function () {
  'use strict';

  var hasNative = !!(window.AndroidApp && window.AndroidApp.isNative && window.AndroidApp.isNative());
  var isMobile = false;
  var mTab = 'read'; // 'read' | 'cards' | 'mind'

  // ============================================================
  // 0. 拦截 blob 下载，改交原生保存（WebView 不支持 <a download>）
  // ============================================================
  var blobStore = new Map();

  if (hasNative) {
    var _createObjectURL = URL.createObjectURL.bind(URL);
    URL.createObjectURL = function (obj) {
      var url = _createObjectURL(obj);
      if (obj instanceof Blob) blobStore.set(url, obj);
      return url;
    };

    var _revokeObjectURL = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = function (url) {
      // 延后释放，保证异步读取时 blob 仍可用
      setTimeout(function () {
        blobStore.delete(url);
        try { _revokeObjectURL(url); } catch (_) {}
      }, 120000);
    };

    var _anchorClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.download && this.href && this.href.indexOf('blob:') === 0 && blobStore.has(this.href)) {
        var blob = blobStore.get(this.href);
        var name = this.download || 'margin_note_export';
        blobToBase64(blob).then(function (b64) {
          AndroidApp.saveFile(name, b64, blob.type || 'application/octet-stream');
        }).catch(function (err) {
          AndroidApp.toast('导出失败：' + (err && err.message ? err.message : err));
        });
        return;
      }
      _anchorClick.call(this);
    };
  }

  function blobToBase64(blob) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () {
        var s = String(reader.result || '');
        var comma = s.indexOf(',');
        resolve(comma >= 0 ? s.slice(comma + 1) : s);
      };
      reader.onerror = function () { reject(new Error('读取导出数据失败')); };
      reader.readAsDataURL(blob);
    });
  }

  // ============================================================
  // 1. 响应式切换
  // ============================================================
  var MQ = window.matchMedia ? window.matchMedia('(max-width: 900px)') : null;

  function applyResponsive() {
    isMobile = MQ ? MQ.matches : window.innerWidth <= 900;
    document.body.classList.toggle('is-mobile', isMobile);
    if (isMobile) {
      applyTabClasses();
      mountEmptyActions();
    } else {
      document.body.classList.remove('m-tab-read', 'm-tab-cards', 'm-tab-mind');
    }
  }

  // ============================================================
  // 2. 构建移动端外壳 DOM
  // ============================================================
  var ICONS = {
    folder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
    more: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="5" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="19" r="1.4" fill="currentColor" stroke="none"/></svg>',
    sliders: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h10M18 7h2M4 12h4M12 12h8M4 17h12M18.5 17h1.5"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="16" cy="17" r="2"/></svg>',
    book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H11v16H5.5A1.5 1.5 0 0 1 4 18.5z"/><path d="M20 5.5A1.5 1.5 0 0 0 18.5 4H13v16h5.5a1.5 1.5 0 0 0 1.5-1.5z"/></svg>',
    cards: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="3.5" width="13" height="15" rx="2.2"/><path d="M4 7.5v11a2 2 0 0 0 2 2h10"/><path d="M9.5 8h6M9.5 11.5h6M9.5 15h4"/></svg>',
    mind: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="9.5" width="6.5" height="5" rx="1.4"/><rect x="14.5" y="3.5" width="6.5" height="5" rx="1.4"/><rect x="14.5" y="15.5" width="6.5" height="5" rx="1.4"/><path d="M9.5 12h2.5c1 0 1.5-.5 1.5-1.5V6.5M12 12v5c0 1 .5 1.5 1.5 1.5H14.5"/></svg>',
    play: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="m10 8.5 6 3.5-6 3.5z" fill="currentColor" stroke="none"/></svg>',
    export: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 15V4m0 0L8 8m4-4 4 4"/><path d="M5 14v4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4"/></svg>',
    upload: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11m0 0-4-4m4 4 4-4"/><path d="M5 14v4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4"/></svg>',
    doc: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3h7l4 4v14H7z"/><path d="M14 3v4h4"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    image: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="14" rx="2"/><circle cx="8.5" cy="10" r="1.6"/><path d="m4 17 5-4.5 3.5 3 3-2.5 4.5 4"/></svg>',
    collapse: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M4 12h10M4 17h16"/><path d="m15 10 3 3-3 3"/></svg>',
    unlink: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M4 4l16 16"/><path d="M9 15l-1.5 1.5a3.5 3.5 0 0 1-5-5L4 10M15 9l1.5-1.5a3.5 3.5 0 0 1 5 5L20 14"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V4.8h6V7M6.5 7l.8 12.2A1.5 1.5 0 0 0 8.8 20.6h6.4a1.5 1.5 0 0 0 1.5-1.4L17.5 7"/><path d="M10 11v5.5M14 11v5.5"/></svg>'
  };

  var chrome = document.createElement('div');
  chrome.id = 'mChrome';
  chrome.innerHTML = [
    '<header class="m-topbar">',
    '  <button class="m-open-btn" id="mBtnOpen" type="button">' + ICONS.folder + '书架</button>',
    '  <div class="m-topbar-title">',
    '    <div class="t1" id="mTitle">MarginNote</div>',
    '    <div class="t2" id="mSubTitle">未打开文档</div>',
    '  </div>',
    '  <button class="m-icon-btn" id="mBtnMore" type="button" aria-label="更多">' + ICONS.more + '</button>',
    '</header>',

    '<div class="m-modebar" id="mModebar">',
    '  <div class="m-modes">',
    '    <button class="m-mode active" type="button" data-mode="select">圈选</button>',
    '    <button class="m-mode" type="button" data-mode="draw">涂鸦</button>',
    '    <button class="m-mode m-mode-eraser" type="button" data-mode="eraser">橡皮</button>',
    '    <button class="m-mode" type="button" data-mode="pan">浏览</button>',
    '    <button class="m-mode" type="button" data-mode="translate">翻译</button>',
    '  </div>',
    '  <button class="m-color-btn" id="mColorBtn" type="button" aria-label="颜色"></button>',
    '  <button class="m-mini-btn" id="mToolBtn" type="button" aria-label="画笔设置">' + ICONS.sliders + '</button>',
    '</div>',

    '<div class="m-color-pop" id="mColorPop">',
    '  <div class="dot selected" data-color="#f59e0b" style="background:#f59e0b"></div>',
    '  <div class="dot" data-color="#10b981" style="background:#10b981"></div>',
    '  <div class="dot" data-color="#3b82f6" style="background:#3b82f6"></div>',
    '  <div class="dot" data-color="#ec4899" style="background:#ec4899"></div>',
    '  <div class="dot" data-color="#8b5cf6" style="background:#8b5cf6"></div>',
    '</div>',

    '<nav class="m-tabbar" id="mTabbar">',
    '  <button class="m-tab active" type="button" data-tab="read">' + ICONS.book + '<span>阅读</span></button>',
    '  <button class="m-tab" type="button" data-tab="cards">' + ICONS.cards + '<span>摘录</span><span class="badge" id="mBadge">0</span></button>',
    '  <button class="m-tab" type="button" data-tab="mind">' + ICONS.mind + '<span>脑图</span></button>',
    '</nav>',

    '<div class="m-backdrop" id="mBackdrop"></div>',

    '<div class="m-sheet" id="mMoreSheet">',
    '  <div class="m-sheet-handle"></div>',
    '  <div class="m-sheet-title">文档</div>',
    '  <button class="m-sheet-item" type="button" data-act="open"><span class="ico">' + ICONS.folder + '</span>打开书架 / 导入 PDF</button>',
    '  <button class="m-sheet-item" type="button" data-act="demo"><span class="ico">' + ICONS.play + '</span>载入示例 PDF</button>',
    '  <button class="m-sheet-item" type="button" data-act="pdfToMd"><span class="ico">' + ICONS.export + '</span>PDF 转 Markdown</button>',
    '  <div class="m-sheet-title">导出与备份</div>',
    '  <button class="m-sheet-item" type="button" data-act="exportHtml"><span class="ico">' + ICONS.export + '</span>导出摘录 HTML</button>',
    '  <button class="m-sheet-item" type="button" data-act="exportJson"><span class="ico">' + ICONS.export + '</span>导出笔记 JSON</button>',
    '  <button class="m-sheet-item" type="button" data-act="importJson"><span class="ico">' + ICONS.upload + '</span>导入笔记 JSON</button>',
    '  <div class="m-sheet-title">设置</div>',
    '  <button class="m-sheet-item" type="button" data-act="translateEngine"><span class="ico">' + ICONS.sliders + '</span>翻译服务设置</button>',
    '</div>',

    '<div class="m-sheet" id="mToolSheet">',
    '  <div class="m-sheet-handle"></div>',
    '  <div class="m-sheet-title">画笔与识别</div>',
    '  <div class="m-sheet-row">',
    '    <span class="label">画笔 / 橡皮粗细</span>',
    '    <input type="range" id="mBrushRange" min="2" max="40" value="4" />',
    '    <span id="mBrushLabel" style="width:38px;text-align:right;color:#64748b;font-size:12.5px;">4px</span>',
    '  </div>',
    '  <div class="m-sheet-row">',
    '    <span class="label">自动 OCR（圈选直接转文字，不保留截图）</span>',
    '    <button class="m-switch" id="mOcrSwitch" type="button" aria-label="自动 OCR"></button>',
    '  </div>',
    '  <div class="m-sheet-row" style="color:#94a3b8;font-size:12px;line-height:1.5;">',
    '    <span class="label">圈选模式下：长按页面 0.3 秒后拖动即可框选；单指滑动用来滚动页面。涂鸦 / 橡皮模式下直接拖动即可绘制。</span>',
    '  </div>',
    '</div>',

    '<div class="m-sheet" id="mNodeSheet">',
    '  <div class="m-sheet-handle"></div>',
    '  <div class="m-sheet-title">节点操作</div>',
    '  <button class="m-sheet-item" type="button" data-nact="child"><span class="ico">' + ICONS.plus + '</span>添加子节点</button>',
    '  <button class="m-sheet-item" type="button" data-nact="image"><span class="ico">' + ICONS.image + '</span>插入图片到内容</button>',
    '  <button class="m-sheet-item" type="button" data-nact="collapse"><span class="ico">' + ICONS.collapse + '</span><span id="mNodeCollapseLabel">折叠 / 展开子树</span></button>',
    '  <button class="m-sheet-item" type="button" data-nact="detach"><span class="ico">' + ICONS.unlink + '</span>断开连线（设为根节点）</button>',
    '  <button class="m-sheet-item danger" type="button" data-nact="delete"><span class="ico">' + ICONS.trash + '</span>删除此节点</button>',
    '</div>'
  ].join('\n');

  function mountEmptyActions() {
    var mobileNow = MQ ? MQ.matches : window.innerWidth <= 900;
    if (!mobileNow) return;
    var hint = document.getElementById('pdfEmptyHint');
    if (!hint || hint.querySelector('.m-empty-actions')) return;
    var wrap = document.createElement('div');
    wrap.className = 'm-empty-actions';
    wrap.innerHTML = '<button type="button" class="primary" id="mEmptyOpen">打开书架</button>'
      + '<button type="button" id="mEmptyDemo">试试示例</button>';
    hint.appendChild(wrap);
    wrap.querySelector('#mEmptyOpen').addEventListener('click', openPdfPicker);
    wrap.querySelector('#mEmptyDemo').addEventListener('click', function () { if (window.loadDemoPdf) loadDemoPdf(); });
    var p = hint.querySelector('p');
    if (p) p.textContent = '纯本地离线使用：书架管理 PDF 与目录、每本书独立保存笔记，圈选摘录 · 涂鸦与橡皮擦 · OCR 转文字 · 图文混排脑图，支持 1GB / 1000+ 页超大型 PDF 流式加载。';
  }

  function mountChrome() {
    if (document.getElementById('mChrome')) return;
    document.body.appendChild(chrome);
    bindChrome();
    // 空态引导按钮
    mountEmptyActions();
    var mmEd = document.getElementById('mmEditComment');
    if (mmEd) mmEd.dataset.placeholder = '输入文字，点「＋ 插图」可一次插入多张图片…';
  }

  // ============================================================
  // 3. 抽屉 / 颜色浮层
  // ============================================================
  var backdrop = null, openSheetEl = null;

  function openSheet(id) {
    closeSheet();
    openSheetEl = document.getElementById(id);
    backdrop = document.getElementById('mBackdrop');
    if (!openSheetEl || !backdrop) return;
    openSheetEl.classList.add('open');
    backdrop.classList.add('open');
    syncSheetValues();
  }

  function closeSheet() {
    if (openSheetEl) openSheetEl.classList.remove('open');
    if (backdrop) backdrop.classList.remove('open');
    openSheetEl = null;
  }

  function closeColorPop() {
    var pop = document.getElementById('mColorPop');
    if (pop) pop.classList.remove('open');
  }

  function syncSheetValues() {
    if (!openSheetEl) return;
    if (openSheetEl.id === 'mToolSheet') {
      var range = document.getElementById('mBrushRange');
      var label = document.getElementById('mBrushLabel');
      if (range) range.value = state.brushSize;
      if (label) label.textContent = state.brushSize + 'px';
      var sw = document.getElementById('mOcrSwitch');
      if (sw) sw.classList.toggle('on', !!state.autoOcr);
    }
  }

  function syncBrushUI() {
    var range = document.getElementById('mBrushRange');
    var label = document.getElementById('mBrushLabel');
    if (range) range.value = state.brushSize;
    if (label) label.textContent = state.brushSize + 'px';
  }

  // ============================================================
  // 4. 标签切换与顶栏同步
  // ============================================================
  function applyTabClasses() {
    if (!isMobile) return;
    document.body.classList.remove('m-tab-read', 'm-tab-cards', 'm-tab-mind');
    document.body.classList.add('m-tab-' + mTab);
    document.querySelectorAll('.m-tab').forEach(function (btn) {
      btn.classList.toggle('active', btn.dataset.tab === mTab);
    });
  }

  // 让整棵脑图自动缩放并平移进屏幕
  function fitMindmapToView() {
    var stage = document.getElementById('mmCanvasStage');
    var container = document.getElementById('mmNodesContainer');
    if (!stage || !container) return;
    var nodes = container.querySelectorAll('.mm-node');
    if (!nodes.length) return;
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    nodes.forEach(function (n) {
      var x = n.offsetLeft, y = n.offsetTop;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + n.offsetWidth);
      maxY = Math.max(maxY, y + n.offsetHeight);
    });
    var w = Math.max(1, maxX - minX);
    var h = Math.max(1, maxY - minY);
    var sw = stage.clientWidth || 360;
    var sh = stage.clientHeight || 500;
    var s = Math.min(1, Math.max(0.35, Math.min((sw - 26) / w, (sh - 26) / h)));
    state.mmTransform = { x: 13 - minX * s, y: 13 - minY * s, scale: s, __inited: true };
    applyMindmapTransform();
  }

  function setTab(tab, opts) {
    opts = opts || {};
    mTab = tab;
    applyTabClasses();
    if (tab === 'cards') {
      if (!opts.fromSwitch && window.switchRightView) window.switchRightView('cards');
    } else if (tab === 'mind') {
      if (!opts.fromSwitch && window.switchRightView) window.switchRightView('mindmap');
      requestAnimationFrame(function () {
        requestAnimationFrame(function () {
          if (!state.mmTransform || !state.mmTransform.__inited) {
            fitMindmapToView();
          }
        });
      });
    } else {
      requestAnimationFrame(function () {
        if (state.pdfDoc) {
          if (state.fitWidthMode && window.fitToWidth) window.fitToWidth(false);
          if (window.updateVisiblePagesLazy) updateVisiblePagesLazy();
        }
      });
    }
    syncHeader();
  }

  function syncHeader() {
    var t1 = document.getElementById('mTitle');
    var t2 = document.getElementById('mSubTitle');
    if (!t1 || !t2) return;
    if (!state.pdfDoc) {
      t1.textContent = 'MarginNote';
      t2.textContent = '未打开文档 · 点击左上角「书架」';
    } else {
      t1.textContent = (state.fileName || '').replace(/\.pdf$/i, '') || 'MarginNote';
      t2.textContent = '共 ' + state.pdfDoc.numPages + ' 页 · ' + state.notes.length + ' 条摘录';
    }
    var badge = document.getElementById('mBadge');
    if (badge) {
      var n = state.notes.length;
      badge.textContent = n > 99 ? '99+' : String(n);
      badge.classList.toggle('show', n > 0);
    }
  }

  function syncActiveModeUI() {
    document.querySelectorAll('.m-mode').forEach(function (btn) {
      var mode = btn.dataset.mode;
      btn.classList.toggle('active', state.toolMode === mode);
    });
    var cb = document.getElementById('mColorBtn');
    if (cb) cb.style.background = state.currentColor;
    document.querySelectorAll('#mColorPop .dot').forEach(function (dot) {
      dot.classList.toggle('selected', dot.dataset.color === state.currentColor);
    });
    document.querySelectorAll('.pdf-overlay-layer').forEach(function (el) {
      el.classList.toggle('touch-none', state.toolMode === 'draw' || state.toolMode === 'eraser');
    });
  }

  // ============================================================
  // 5. 打开文档 / 示例 / 导出导入
  // ============================================================
  function openPdfPicker() {
    closeSheet();
    closeColorPop();
    if (window.MNLibrary) {
      MNLibrary.openBookshelf();
      return;
    }
    if (hasNative) {
      AndroidApp.pickPdf();
    } else {
      var input = document.getElementById('pdfFileInput');
      if (input) input.click();
    }
  }

  function bindChrome() {
    document.getElementById('mBtnOpen').addEventListener('click', openPdfPicker);
    document.getElementById('mBtnMore').addEventListener('click', function () { openSheet('mMoreSheet'); });
    document.getElementById('mToolBtn').addEventListener('click', function () { openSheet('mToolSheet'); });

    document.getElementById('mBackdrop').addEventListener('click', function () {
      closeSheet();
      closeColorPop();
    });

    document.getElementById('mColorBtn').addEventListener('click', function (e) {
      e.stopPropagation();
      var pop = document.getElementById('mColorPop');
      pop.classList.toggle('open');
    });

    document.getElementById('mColorPop').addEventListener('click', function (e) {
      var dot = e.target.closest('.dot');
      if (!dot) return;
      state.currentColor = dot.dataset.color;
      document.querySelectorAll('.color-dot').forEach(function (d) {
        d.classList.toggle('selected', d.dataset.color === state.currentColor);
      });
      syncActiveModeUI();
      closeColorPop();
    });

    document.querySelectorAll('.m-mode').forEach(function (btn) {
      btn.addEventListener('click', function () {
        setToolMode(btn.dataset.mode);
        syncActiveModeUI();
      });
    });

    document.querySelectorAll('.m-tab').forEach(function (btn) {
      btn.addEventListener('click', function () {
        closeColorPop();
        setTab(btn.dataset.tab);
      });
    });

    document.getElementById('mMoreSheet').addEventListener('click', function (e) {
      var item = e.target.closest('.m-sheet-item');
      if (!item) return;
      var act = item.dataset.act;
      closeSheet();
      setTimeout(function () {
        if (act === 'open') openPdfPicker();
        else if (act === 'demo') { if (window.loadDemoPdf) loadDemoPdf(); }
        else if (act === 'exportHtml') { if (window.exportCardsHtml) exportCardsHtml(); }
        else if (act === 'pdfToMd') { if (window.openPdfToMarkdown) window.openPdfToMarkdown(); }
        else if (act === 'exportJson') { if (window.exportJsonData) exportJsonData(); }
        else if (act === 'translateEngine') { if (window.openTranslateEngineModal) window.openTranslateEngineModal(); }
        else if (act === 'importJson') {
          var inp = document.getElementById('jsonFileInput');
          if (inp) inp.click();
        }
      }, 180);
    });

    var brushRange = document.getElementById('mBrushRange');
    brushRange.addEventListener('input', function () {
      setBrushSize(brushRange.value);
      syncBrushUI();
    });

    document.getElementById('mOcrSwitch').addEventListener('click', function () {
      toggleAutoOcr();
      this.classList.toggle('on', !!state.autoOcr);
      // 小按钮也同步
      var ob = document.getElementById('btnAutoOcr');
      if (ob) ob.classList.toggle('ocr-on', !!state.autoOcr);
    });

    document.getElementById('mNodeSheet').addEventListener('click', function (e) {
      var item = e.target.closest('.m-sheet-item');
      if (!item) return;
      var act = item.dataset.nact;
      var id = state.contextNoteId;
      closeSheet();
      if (!id) return;
      if (act === 'child') {
        state.selectedNoteId = id;
        addMindmapNode('child');
      } else if (act === 'image') {
        selectNote(id, { jumpPdf: false, openInspector: true });
        var ed = document.getElementById('mmEditComment');
        if (window.triggerInlineImageUpload) triggerInlineImageUpload(id, ed);
      } else if (act === 'collapse') {
        toggleNodeCollapse(id);
      } else if (act === 'detach') {
        var note = state.notes.find(function (n) { return n.id === id; });
        if (note && note.parentId) {
          note.parentId = null;
          renderMindMap();
          showToast('已断开父子连线，设为独立根节点');
        }
      } else if (act === 'delete') {
        deleteNote(id);
        state.contextNoteId = null;
      }
    });
  }

  // ============================================================
  // 6. 函数包装：让移动端 UI 与桌面逻辑保持同步
  // ============================================================
  function wrapGlobals() {
    var _setToolMode = window.setToolMode;
    window.setToolMode = function (mode) {
      _setToolMode(mode);
      syncActiveModeUI();
    };

    var _switch = window.switchRightView;
    window.switchRightView = function (view) {
      _switch(view);
      if (!isMobile) return;
      if (view === 'cards') {
        mTab = 'cards';
        applyTabClasses();
      } else if (view === 'mindmap') {
        mTab = 'mind';
        applyTabClasses();
      }
    };

    var _refresh = window.refreshAllViews;
    window.refreshAllViews = function () {
      _refresh();
      syncHeader();
    };

    var _loadSource = window.loadPdfSource;
    window.loadPdfSource = function (sourceObj, title) {
      var p = _loadSource(sourceObj, title);
      if (p && p.then) {
        p.then(function () {
          syncHeader();
          // 首次加载后按手机屏幕可用宽度重新适配一次，保证与后续切页缩放一致
          if (isMobile && state.fitWidthMode && state.pdfDoc && window.fitToWidth) {
            requestAnimationFrame(function () { window.fitToWidth(false); });
          }
        }).catch(function () {});
      }
      return p;
    };

    var _setBrush = window.setBrushSize;
    window.setBrushSize = function (val) {
      _setBrush(val);
      syncBrushUI();
    };

    var _toggleOcr = window.toggleAutoOcr;
    window.toggleAutoOcr = function () {
      _toggleOcr();
      var sw = document.getElementById('mOcrSwitch');
      if (sw) sw.classList.toggle('on', !!state.autoOcr);
    };

    // 适配手机屏宽的「适应宽度」，留边更小
    window.fitToWidth = async function (preserveScroll) {
      if (preserveScroll === undefined) preserveScroll = true;
      if (!state.pdfDoc) return;
      state.fitWidthMode = true;
      var btn = document.getElementById('btnFitWidth');
      if (btn) btn.classList.add('fit-active');
      var container = document.getElementById('pdfScrollContainer');
      var availableW = Math.max(180, container.clientWidth - 14);
      var newScale = Math.max(0.4, Math.min(2.2, +(availableW / state.basePageWidth).toFixed(3)));
      if (Math.abs(newScale - state.scale) < 0.008) return;
      await applyNewScale(newScale, preserveScroll);
    };

    // 手机端脑图默认缩小以显示更多节点
    var _resetMm = window.resetMindmapView;
    window.resetMindmapView = function () {
      if (isMobile) {
        fitMindmapToView();
      } else {
        _resetMm();
      }
    };
  }

  function openNodeSheet(noteId) {
    var note = state.notes.find(function (n) { return n.id === noteId; });
    if (!note) return;
    state.contextNoteId = noteId;
    state.selectedNoteId = noteId;
    if (state.rightView === 'mindmap') {
      document.querySelectorAll('.mm-node').forEach(function (n) {
        n.classList.toggle('selected', n.dataset.noteId === noteId);
      });
      updateMindmapInspector();
    }
    var label = document.getElementById('mNodeCollapseLabel');
    var hasChildren = state.notes.some(function (n) { return n.parentId === noteId; });
    if (label) label.textContent = (note.collapsed ? '展开子树' : '折叠子树') + (hasChildren ? '' : '（暂无子节点）');
    openSheet('mNodeSheet');
  }

  // ============================================================
  // 7. 触屏手势
  // ============================================================
  var T = null; // 当前手势

  function fireMouse(target, type, x, y) {
    var ev = new MouseEvent(type, {
      view: window,
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: y,
      button: 0,
      buttons: type === 'mouseup' ? 0 : 1
    });
    target.dispatchEvent(ev);
  }

  function touchDist(touches) {
    var dx = touches[0].clientX - touches[1].clientX;
    var dy = touches[0].clientY - touches[1].clientY;
    return Math.sqrt(dx * dx + dy * dy) || 1;
  }

  function cancelGesture() {
    if (!T) return;
    if (T.type === 'pdf-select-pending') clearTimeout(T.timer);
    if (T.type === 'mm-mouse' && T.lpTimer) clearTimeout(T.lpTimer);
    if (T.type === 'mm-pinch') {
      var layer = document.getElementById('mmTransformLayer');
      if (layer) layer.classList.remove('no-anim');
    }
    T = null;
  }

  function onTouchStart(e) {
    if (!isMobile) return;
    var target = e.target;
    if (!target || !target.closest) return;

    // 抽屉打开时，不拦截手势
    if (openSheetEl) return;

    // 双指手势：优先处理为缩放
    if (e.touches.length === 2) {
      var overlay2 = target.closest('.pdf-overlay-layer');
      var stage2 = target.closest('#mmCanvasStage');
      if (overlay2 && mTab === 'read' && state.pdfDoc) {
        cancelGesture();
        T = { type: 'pdf-pinch', startDist: touchDist(e.touches), startScale: state.scale, ratio: 1 };
        e.preventDefault();
      } else if (stage2) {
        cancelGesture();
        var layer = document.getElementById('mmTransformLayer');
        if (layer) layer.classList.add('no-anim');
        T = { type: 'mm-pinch', startDist: touchDist(e.touches), startScale: state.mmTransform.scale };
        e.preventDefault();
      }
      return;
    }
    if (e.touches.length !== 1) return;

    var t = e.touches[0];

    // ---- PDF 页面 ----
    var overlay = target.closest('.pdf-overlay-layer');
    if (overlay && mTab === 'read') {
      var mode = state.toolMode;
      if (mode === 'draw' || mode === 'eraser') {
        e.preventDefault();
        T = { type: 'pdf-mouse', overlay: overlay, lastX: t.clientX, lastY: t.clientY };
        fireMouse(overlay, 'mousedown', t.clientX, t.clientY);
        if (state.toolMode === 'draw') {
          document.querySelectorAll('.pdf-overlay-layer').forEach(function (el) { el.classList.add('touch-none'); });
        }
      } else if (mode === 'select' || mode === 'translate') {
        if (mode === 'select' && target.closest('.excerpt-box')) {
          // 点选摘录框：交给原生 click；长按则仍可拖选？这里保持简单，直接放行
          return;
        }
        T = {
          type: 'pdf-select-pending',
          overlay: overlay,
          startX: t.clientX,
          startY: t.clientY,
          lastX: t.clientX,
          lastY: t.clientY,
          active: false,
          timer: 0
        };
        T.timer = setTimeout(function () {
          if (!T || T.type !== 'pdf-select-pending') return;
          T.active = true;
          fireMouse(T.overlay, 'mousedown', T.startX, T.startY);
        }, 300);
      }
      return;
    }

    // ---- 脑图舞台 ----
    var stage = target.closest('#mmCanvasStage');
    if (stage) {
      if (target.closest('.mm-collapse-btn')) return; // 保留原生 click
      e.preventDefault();
      T = { type: 'mm-mouse', lastX: t.clientX, lastY: t.clientY, lpTimer: 0,
            target: target, startX: t.clientX, startY: t.clientY, moved: false };
      var nodeEl = target.closest('.mm-node');
      if (nodeEl) {
        var nodeId = nodeEl.dataset.noteId;
        var sx = t.clientX, sy = t.clientY;
        T.lpTimer = setTimeout(function () {
          if (!T || T.type !== 'mm-mouse') return;
          T.lpTimer = 0;
          openNodeSheet(nodeId);
        }, 520);
        T.lpStartX = sx;
        T.lpStartY = sy;
      }
      fireMouse(target, 'mousedown', t.clientX, t.clientY);
      return;
    }
  }

  function onTouchMove(e) {
    if (!isMobile || !T || openSheetEl) return;
    var t = e.touches && e.touches[0];
    if (!t) return;

    if (T.type === 'pdf-mouse' || T.type === 'mm-mouse') {
      e.preventDefault();
      if (Math.hypot(t.clientX - T.startX, t.clientY - T.startY) > 10) {
        T.moved = true;
        if (T.lpTimer) {
          clearTimeout(T.lpTimer);
          T.lpTimer = 0;
        }
      }
      T.lastX = t.clientX;
      T.lastY = t.clientY;
      fireMouse(window, 'mousemove', t.clientX, t.clientY);
      return;
    }

    if (T.type === 'pdf-select-pending') {
      if (!T.active) {
        if (Math.hypot(t.clientX - T.startX, t.clientY - T.startY) > 10) {
          clearTimeout(T.timer);
          T = null; // 让页面自然滚动
        }
      } else {
        e.preventDefault();
        T.lastX = t.clientX;
        T.lastY = t.clientY;
        fireMouse(window, 'mousemove', t.clientX, t.clientY);
      }
      return;
    }

    if (T.type === 'pdf-pinch') {
      if (e.touches.length >= 2) {
        e.preventDefault();
        T.ratio = touchDist(e.touches) / T.startDist;
      }
      return;
    }

    if (T.type === 'mm-pinch') {
      if (e.touches.length >= 2) {
        e.preventDefault();
        var s = T.startScale * (touchDist(e.touches) / T.startDist);
        s = Math.max(0.35, Math.min(2.2, s));
        state.mmTransform.scale = s;
        applyMindmapTransform();
      }
    }
  }

  function onTouchEnd(e) {
    if (!isMobile || !T) return;

    if (T.type === 'pdf-mouse' || T.type === 'mm-mouse') {
      var ch = e.changedTouches && e.changedTouches[0];
      var x = ch ? ch.clientX : T.lastX;
      var y = ch ? ch.clientY : T.lastY;
      var wasClick = !T.moved && T.type === 'mm-mouse' && T.target && e.type !== 'touchcancel';
      var clickTarget = T.target;
      if (T.lpTimer) clearTimeout(T.lpTimer);
      T = null;
      fireMouse(window, 'mouseup', x, y);
      if (wasClick && clickTarget && clickTarget.closest) {
        var mmImg = clickTarget.closest('.mm-node-comment img');
        if (mmImg && mmImg.src) {
          var lb = document.getElementById('lightbox');
          var lbImg = document.getElementById('lightboxImg');
          if (lb && lbImg) {
            lbImg.src = mmImg.src;
            lb.classList.add('open');
          }
        }
      }
      return;
    }

    if (T.type === 'pdf-select-pending') {
      if (!T.active) {
        clearTimeout(T.timer);
        T = null;
        return;
      }
      var ch2 = e.changedTouches && e.changedTouches[0];
      var x2 = ch2 ? ch2.clientX : T.lastX;
      var y2 = ch2 ? ch2.clientY : T.lastY;
      T = null;
      fireMouse(window, 'mouseup', x2, y2);
      return;
    }

    if (T.type === 'pdf-pinch') {
      if (!e.touches || e.touches.length < 2) {
        var st = T;
        T = null;
        applyPinchZoom(st);
      }
      return;
    }

    if (T.type === 'mm-pinch') {
      if (!e.touches || e.touches.length < 2) {
        var layer = document.getElementById('mmTransformLayer');
        if (layer) layer.classList.remove('no-anim');
        T = null;
      }
    }
  }

  function applyPinchZoom(st) {
    if (!state.pdfDoc) return;
    if (Math.abs(st.ratio - 1) < 0.05) return;
    var target = +(st.startScale * st.ratio).toFixed(3);
    target = Math.max(0.4, Math.min(2.2, target));
    state.fitWidthMode = false;
    var btn = document.getElementById('btnFitWidth');
    if (btn) btn.classList.remove('fit-active');
    if (window.applyNewScale) applyNewScale(target, true);
  }

  // ============================================================
  // 8. 图片轻点放大（脑图节点内插图）
  // ============================================================
  function onDocClick(e) {
    if (!isMobile) return;
    var target = e.target;
    if (!target || !target.closest) return;

    // 摘录卡片的「第 N 页 · 定位」：先切到阅读标签，等页面显示后再滚动定位
    var badge = target.closest('.page-badge');
    if (badge && !badge.classList.contains('custom-badge')) {
      var card = badge.closest('.note-card');
      if (card && card.dataset.noteId) {
        e.preventDefault();
        e.stopPropagation();
        var noteId = card.dataset.noteId;
        setTab('read');
        requestAnimationFrame(function () {
          requestAnimationFrame(function () {
            if (window.selectNote) selectNote(noteId, { jumpPdf: true, openInspector: false });
          });
        });
        return;
      }
    }

    // 脑图编辑栏「跳回 PDF」
    if (target.closest('#mmBtnJumpPdf')) {
      e.preventDefault();
      e.stopPropagation();
      setTab('read');
      requestAnimationFrame(function () {
        requestAnimationFrame(function () {
          if (window.jumpToSelectedNodePdf) jumpToSelectedNodePdf();
        });
      });
      return;
    }

    var mmImg = target.closest('.mm-node-comment img');
    if (mmImg && mmImg.src) {
      e.preventDefault();
      e.stopPropagation();
      var lb = document.getElementById('lightbox');
      var img = document.getElementById('lightboxImg');
      if (lb && img) {
        img.src = mmImg.src;
        lb.classList.add('open');
      }
    }
  }

  // ============================================================
  // 9. 原生回调
  // ============================================================
  window.__native = window.__native || {};

  // ---- 脑图 / 卡片插图：原生系统图片选择器（多选 / HEIF / EXIF 方向 / 压缩都在原生完成）----
  var nativeImgReq = null;
  window.MNImagePicker = {
    pick: function () {
      if (!hasNative || !AndroidApp.pickImages) return false;
      var reqId = 'img_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
      nativeImgReq = reqId;
      try {
        AndroidApp.pickImages(reqId);
        return true;
      } catch (err) {
        nativeImgReq = null;
        return false;
      }
    }
  };

  window.__native.onImagesPicked = function (res) {
    res = res || {};
    if (nativeImgReq && res.requestId && res.requestId !== nativeImgReq) return;
    nativeImgReq = null;
    var target = state.pendingInlineTarget;
    state.pendingInlineTarget = null;

    if (res.error || !res.images || !res.images.length) {
      if (res.error === '已取消选择') return;
      showToast('插图失败：' + (res.error || '未选择图片'), 3000);
      return;
    }
    if (!target) return;
    var note = state.notes.find(function (n) { return n.id === target.noteId; });
    if (!note) {
      showToast('目标节点已不存在');
      return;
    }
    insertImageUrlsIntoEditor(target.editorEl, note, res.images, target.range);
    if (res.failed > 0) {
      showToast('已插入 ' + res.images.length + ' 张，' + res.failed + ' 张无法读取', 3000);
    }
  };

  window.__native.handleBack = function () {
    if (window.MNLibrary && MNLibrary.handleBack && MNLibrary.handleBack()) return true;
    if (openSheetEl) { closeSheet(); return true; }
    if (document.getElementById('mColorPop').classList.contains('open')) { closeColorPop(); return true; }
    if (document.getElementById('lightbox').classList.contains('open')) {
      document.getElementById('lightbox').classList.remove('open');
      return true;
    }
    if (mTab !== 'read') { setTab('read'); return true; }
    return false;
  };

  // ============================================================
  // 10. 初始化
  // ============================================================
  function init() {
    mountChrome();
    wrapGlobals();
    applyResponsive();
    if (MQ) {
      var listener = function () {
        applyResponsive();
        if (isMobile) syncHeader();
        syncActiveModeUI();
      };
      if (MQ.addEventListener) MQ.addEventListener('change', listener);
      else if (MQ.addListener) MQ.addListener(listener);
      window.addEventListener('resize', function () {
        applyResponsive();
        syncActiveModeUI();
      });
    }

    // 初始标签
    if (isMobile) {
      mTab = 'read';
      applyTabClasses();
    }
    syncActiveModeUI();
    syncHeader();
    syncBrushUI();

    // 滚动时更新页码副标题
    var container = document.getElementById('pdfScrollContainer');
    if (container) {
      var scrollTimer = null;
      container.addEventListener('scroll', function () {
        if (!isMobile) return;
        clearTimeout(scrollTimer);
        scrollTimer = setTimeout(syncHeader, 160);
      }, { passive: true });
    }

    document.addEventListener('touchstart', onTouchStart, { capture: true, passive: false });
    document.addEventListener('touchmove', onTouchMove, { capture: true, passive: false });
    document.addEventListener('touchend', onTouchEnd, { capture: true, passive: false });
    document.addEventListener('touchcancel', onTouchEnd, { capture: true, passive: false });
    document.addEventListener('click', onDocClick, true);

    // 书架相关事件：打开 / 删除书籍后同步顶栏与标签，空态提示重建后重新挂按钮
    document.addEventListener('mn:header', syncHeader);
    document.addEventListener('mn:emptyhint', mountEmptyActions);
    document.addEventListener('mn:bookopened', function () {
      closeSheet();
      closeColorPop();
      if (isMobile) setTab('read');
      syncHeader();
    });
    document.addEventListener('mn:bookclosed', function () {
      syncHeader();
    });

    // 每次从后台回到前台，刷新顶栏（内存紧张时 WebView 可能已重载）
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) {
        syncHeader();
        syncActiveModeUI();
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
