/*!
 * pdf2md.js — 数字版 PDF → Markdown（纯本地、规则版，参考 docling 的数字 PDF 解析流水线）
 *
 * 流程：
 *   1. 用 pdf.js 读取每页文字层（字符、位置、字号、字体族），按几何位置聚成「行」，行内按大间隙拆成「单元格」；
 *   2. 两遍分析：跨页重复出现的页眉/页脚、纯页码行自动剔除；按字符数加权统计正文字号；
 *   3. 阅读顺序：自动识别双栏版式（同一水平行拆成左/右两栏，先读完左栏再读右栏，通栏元素作分节）；
 *   4. 块分类：
 *        - 代码块（等宽字体，按 x 偏移恢复缩进）；
 *        - 标题（相对正文字号分级 H1~H4，连续同字号标题行合并）；
 *        - 表格（连续多行、多列左边界对齐 → Markdown 管道表格）；
 *        - 列表（• / - / 1. / (1) / ① / 一、 等标记，缩进层级与续行合并）；
 *        - 正文段落（同一段内的折行拼回整句：中文不插空格、英文补空格、行尾断词去连字符，
 *          在空行 / 段首缩进 / 句末且上一行未排满等段落边界才分段）；
 *   5. 输出 Markdown；多页文档每页前加 `<!-- 第 N 页 -->` 注释。
 *
 * 只处理有文字层的数字版 PDF；扫描件 / 纯图片页不会做 OCR，会在对应页标注说明。
 */
(function (global) {
  'use strict';

  var MONO_RE = /mono|courier|consol|menlo|fixed|\bcode\b|typewriter/i;
  var PAGE_NUM_RE = /^(?:第\s*\d{1,4}\s*页(?:\s*[\/／]\s*共?\s*\d{1,4}\s*页?)?|\d{1,4}\s*[\/／]\s*\d{1,4}|[-–—]?\s*\d{1,4}\s*[-–—]?|page\s*\d{1,4}(?:\s*(?:of|\/)\s*\d{1,4})?|[ivxlcdm]{1,8})$/i;

  // ---------------- 基础文本工具 ----------------

  function isCjkIdeo(ch) {
    if (!ch) return false;
    var c = ch.charCodeAt(0);
    return (c >= 0x3400 && c <= 0x9fff) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0x20000 && c <= 0x2ebef);
  }

  function isCjkPunct(ch) {
    if (!ch) return false;
    var c = ch.charCodeAt(0);
    if ((c >= 0x3000 && c <= 0x303f) || (c >= 0xff00 && c <= 0xffef)) return true;
    return '“”‘’…—–·《》〈〉「」『』【】〔〕'.indexOf(ch) >= 0;
  }

  /** 汉字 / 假名 / 全角标点等「CJK 体系」字符（不含英文半角标点）。 */
  function isCjkChar(ch) {
    if (!ch) return false;
    var c = ch.charCodeAt(0);
    return (c >= 0x3000 && c <= 0x9fff) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xff00 && c <= 0xffef) || isCjkPunct(ch);
  }

  function normalizeKey(text) {
    return String(text || '').toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
  }

  function isMonoFamily(fam) {
    return MONO_RE.test(String(fam || ''));
  }

  function endsSentence(text) {
    return /[.!?。！？…]["'”’』」）)\]】]?$/.test(String(text || '').trim());
  }

  /** 部分 PDF 文字层把汉字映射到「康熙部首 / CJK 兼容汉字」区（如 ⾔ ⽂ ⾥），用 NFKC 单字还原成正常汉字。 */
  function fixCjkCompat(str) {
    if (!/[\u2e80-\u2fdf\uf900-\ufaff]/.test(str)) return str;
    var extra = {
      '⺜': '日', '⺝': '月', '⺟': '母', '⺠': '民', '⺮': '竹', '⺶': '羊',
      '⻁': '虎', '⻂': '衤', '⻄': '西', '⻅': '见', '⻆': '角', '⻇': '角',
      '⻈': '讠', '⻉': '贝', '⻊': '足', '⻋': '车', '⻌': '辶', '⻍': '辶',
      '⻎': '辶', '⻏': '阝', '⻐': '钅', '⻑': '长', '⻒': '镸', '⻓': '长',
      '⻔': '门', '⻕': '阜', '⻖': '阝', '⻗': '雨', '⻘': '青', '⻙': '韦',
      '⻚': '页', '⻛': '风', '⻜': '飞', '⻝': '食', '⻞': '食', '⻟': '食',
      '⻠': '饣', '⻢': '马', '⻣': '骨', '⻤': '鬼', '⻥': '鱼',
      '⻦': '鸟', '⻧': '卤', '⻨': '麦', '⻩': '黄', '⻪': '黾', '⻫': '齐',
      '⻬': '齐', '⻭': '齿', '⻮': '齿', '⻯': '龙', '⻰': '龙', '⻱': '龟',
      '⻲': '龟', '⻳': '龟'
    };
    return str.replace(/[\u2e80-\u2fdf\uf900-\ufaff]/g, function (ch) {
      if (extra[ch]) return extra[ch];
      try {
        var n = ch.normalize('NFKC');
        return (n && n.length === 1) ? n : ch;
      } catch (e) {
        return ch;
      }
    });
  }

  /**
   * 行内拼接（同一行或同一段折行）：
   *  - 英文之间补空格；中文与中文 / 中文标点之间不补空格；
   *  - 中文与英文 / 数字混排时补一个空格（如「使用 PaddleOCR 识别」）；
   *  - 行尾英文断词去连字符（transla- + tion → translation）。
   */
  function joinInline(a, b) {
    a = String(a || '').replace(/\s+$/, '');
    b = String(b || '').replace(/^\s+/, '');
    if (!a) return b;
    if (!b) return a;
    var x = a[a.length - 1], y = b[0];
    if (/[A-Za-z]-$/.test(a) && /^[a-z]/.test(b)) return a.slice(0, -1) + b;
    if (isCjkPunct(x) || isCjkPunct(y)) return a + b;
    var xc = isCjkChar(x), yc = isCjkChar(y);
    if (xc && yc) return a + b;
    if (xc !== yc) return a + ' ' + b;
    if (/[,.;:!?)\]}]/.test(y) || /[(\[{]/.test(x)) return a + b;
    return a + ' ' + b;
  }

  // ---------------- 文字层 → 行 / 单元格 ----------------

  function collectItems(textContent, viewport) {
    var pdfjs = global.pdfjsLib;
    var util = (pdfjs && pdfjs.Util && pdfjs.Util.transform) ? pdfjs.Util.transform : null;
    var styles = textContent.styles || {};
    var src = textContent.items || [];
    var items = [];
    for (var i = 0; i < src.length; i++) {
      var raw = src[i];
      if (!raw || typeof raw.str !== 'string') continue;
      var str = fixCjkCompat(raw.str).replace(/\u00a0/g, ' ');
      if (!str.trim()) continue;
      var t = raw.transform || [1, 0, 0, 1, 0, 0];
      var m = util ? util(viewport.transform, t) : t;
      var uLen = Math.hypot(m[0], m[1]) || 1;
      var vLen = Math.hypot(m[2], m[3]) || 1;
      var ux = m[0] / uLen, uy = m[1] / uLen;
      var vx = m[2] / vLen, vy = m[3] / vLen;
      var w = Number(raw.width) || 0;
      var h = Number(raw.height) || vLen || 10;
      var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      var pts = [[0, 0], [w, 0], [0, h], [w, h]];
      for (var k = 0; k < 4; k++) {
        var x = m[4] + ux * pts[k][0] + vx * pts[k][1];
        var y = m[5] + uy * pts[k][0] + vy * pts[k][1];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      var style = styles[raw.fontName] || {};
      var fontSize = Math.hypot(m[2], m[3]) || Math.hypot(m[0], m[1]) || Math.max(1, maxY - minY);
      items.push({
        str: str,
        x0: minX, x1: maxX, y0: minY, y1: maxY,
        cy: (minY + maxY) / 2,
        h: Math.max(1, maxY - minY),
        fontSize: fontSize,
        family: String(style.fontFamily || raw.fontName || '')
      });
    }
    return items;
  }

  function finalizeCell(c) {
    var its = c.items.slice().sort(function (a, b) { return a.x0 - b.x0; });
    var text = '';
    var prevX1 = null;
    var fw = {}, famW = {}, famMain = '', famMainLen = -1;
    var monoLen = 0, totalLen = 0;
    for (var i = 0; i < its.length; i++) {
      var it = its[i];
      var gap = prevX1 === null ? 0 : it.x0 - prevX1;
      if (text) {
        var prevCh = text[text.length - 1];
        var nextCh = it.str[0] || '';
        var cjkPair = (isCjkChar(prevCh) || isCjkPunct(prevCh)) && (isCjkChar(nextCh) || isCjkPunct(nextCh));
        var need = prevCh !== ' ' && nextCh !== ' ' && !cjkPair;
        if (need && gap > Math.max(0.5, it.fontSize * 0.1)) {
          if (isMonoFamily(it.family)) {
            var n = Math.max(1, Math.round(gap / Math.max(1, it.fontSize * 0.6)));
            text += new Array(Math.min(n, 30) + 1).join(' ');
          } else {
            text += ' ';
          }
        }
      }
      text += it.str;
      prevX1 = it.x1;
      var len = it.str.replace(/\s+/g, '').length;
      if (len > 0) {
        var fk = it.fontSize.toFixed(1);
        fw[fk] = (fw[fk] || 0) + len;
        famW[it.family] = (famW[it.family] || 0) + len;
        if (it.family && len > famMainLen) { famMain = it.family; famMainLen = len; }
        totalLen += len;
        if (isMonoFamily(it.family)) monoLen += len;
      }
    }
    var fontSize = 0, best = -1;
    Object.keys(fw).forEach(function (k) {
      if (fw[k] > best) { best = fw[k]; fontSize = parseFloat(k); }
    });
    if (!fontSize) fontSize = its[0].fontSize || 10;
    return {
      x0: c.x0, x1: c.x1, y0: c.y0, y1: c.y1,
      text: text.replace(/\t/g, ' '),
      fontSize: fontSize,
      family: famMain || '',
      monoLen: monoLen, totalLen: totalLen
    };
  }

  function makeRow(group) {
    var items = group.items.slice().sort(function (a, b) { return a.x0 - b.x0; });
    var cellsRaw = [];
    var cur = null;
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (!cur) {
        cur = { x0: it.x0, x1: it.x1, y0: it.y0, y1: it.y1, items: [it] };
        cellsRaw.push(cur);
        continue;
      }
      var gap = it.x0 - cur.x1;
      var sep = Math.max((it.fontSize || 10) * 1.25, 5);
      if (gap > sep) {
        cur = { x0: it.x0, x1: it.x1, y0: it.y0, y1: it.y1, items: [it] };
        cellsRaw.push(cur);
      } else {
        cur.items.push(it);
        if (it.x1 > cur.x1) cur.x1 = it.x1;
        if (it.y0 < cur.y0) cur.y0 = it.y0;
        if (it.y1 > cur.y1) cur.y1 = it.y1;
      }
    }
    var cells = cellsRaw.map(finalizeCell);
    var main = cells[0];
    var mainLen = -1;
    var monoLen = 0, totalLen = 0;
    cells.forEach(function (c) {
      if (c.totalLen > mainLen) { main = c; mainLen = c.totalLen; }
      monoLen += c.monoLen;
      totalLen += c.totalLen;
    });
    var text = '';
    cells.forEach(function (c) {
      var t = c.text.trim();
      if (!t) return;
      text = text ? joinInline(text, t) : t;
    });
    return {
      x0: cells[0].x0, x1: cells[cells.length - 1].x1,
      y0: group.y0, y1: group.y1,
      cy: (group.y0 + group.y1) / 2,
      h: Math.max(1, group.y1 - group.y0),
      cells: cells,
      text: text,
      fontSize: main ? main.fontSize : 10,
      family: main ? main.family : '',
      monoRatio: totalLen ? monoLen / totalLen : 0
    };
  }

  function buildRows(items) {
    if (!items.length) return [];
    var sorted = items.slice().sort(function (a, b) {
      return (a.cy - b.cy) || (a.x0 - b.x0);
    });
    var groups = [];
    for (var i = 0; i < sorted.length; i++) {
      var it = sorted[i];
      var g = groups.length ? groups[groups.length - 1] : null;
      var tol = g ? Math.max(2, Math.max(g.hMax, it.h) * 0.42) : 0;
      if (g && Math.abs(it.cy - g.cy) <= tol) {
        g.items.push(it);
        g.cy = (g.cy * (g.items.length - 1) + it.cy) / g.items.length;
        if (it.h > g.hMax) g.hMax = it.h;
        if (it.y0 < g.y0) g.y0 = it.y0;
        if (it.y1 > g.y1) g.y1 = it.y1;
      } else {
        groups.push({ cy: it.cy, hMax: it.h, y0: it.y0, y1: it.y1, items: [it] });
      }
    }
    return groups.map(makeRow);
  }

  async function collectPageRows(page) {
    var viewport = page.getViewport({ scale: 1 });
    var textContent = await page.getTextContent();
    var items = collectItems(textContent, viewport);
    return {
      pageNum: page.pageNumber || 0,
      width: viewport.width,
      height: viewport.height,
      rows: buildRows(items)
    };
  }

  // ---------------- 双栏版式检测与重排 ----------------

  function mergeSide(row, cells) {
    var c = cells[0];
    if (cells.length === 1) {
      return {
        x0: c.x0, x1: c.x1, y0: row.y0, y1: row.y1, cy: row.cy, h: row.h,
        cells: [c], text: c.text.trim(),
        fontSize: c.fontSize, family: c.family,
        monoRatio: c.totalLen ? c.monoLen / c.totalLen : 0
      };
    }
    var text = '';
    var monoLen = 0, totalLen = 0;
    var main = c, mainLen = -1;
    cells.forEach(function (cc) {
      var t = cc.text.trim();
      if (t) text = text ? joinInline(text, t) : t;
      monoLen += cc.monoLen; totalLen += cc.totalLen;
      if (cc.totalLen > mainLen) { main = cc; mainLen = cc.totalLen; }
    });
    var merged = {
      x0: cells[0].x0, x1: cells[cells.length - 1].x1,
      y0: row.y0, y1: row.y1,
      text: text, fontSize: main.fontSize, family: main.family,
      monoLen: monoLen, totalLen: totalLen
    };
    return {
      x0: merged.x0, x1: merged.x1, y0: row.y0, y1: row.y1, cy: row.cy, h: row.h,
      cells: [merged], text: text,
      fontSize: main.fontSize, family: main.family,
      monoRatio: totalLen ? monoLen / totalLen : 0
    };
  }

  function medianNum(arr) {
    if (!arr.length) return 0;
    var a = arr.slice().sort(function (x, y) { return x - y; });
    return a[Math.floor(a.length / 2)];
  }

  function splitTwoColumnRow(row, pageW, minRatio, geom) {
    var cells = row.cells;
    if (cells.length < 2) return null;
    var mid = pageW / 2;
    var splitIdx = -1;
    for (var i = 0; i < cells.length - 1; i++) {
      if (cells[i].x1 <= mid + pageW * 0.05 && cells[i + 1].x0 >= mid - pageW * 0.05) { splitIdx = i; break; }
    }
    if (splitIdx < 0) return null;
    var leftCells = cells.slice(0, splitIdx + 1);
    var rightCells = cells.slice(splitIdx + 1);
    var lw = leftCells[leftCells.length - 1].x1 - leftCells[0].x0;
    var rw = rightCells[rightCells.length - 1].x1 - rightCells[0].x0;
    var minW = pageW * (minRatio || 0.22);
    if (lw < minW || rw < minW) return null;
    // 已确认是双栏页时，用两栏的实际左边界校验，避免把居中的通栏标题误拆成左右两块
    if (geom && geom.leftX0 && geom.rightX0) {
      var tol = Math.max(14, pageW * 0.055);
      if (Math.abs(leftCells[0].x0 - geom.leftX0) > tol) return null;
      if (Math.abs(rightCells[0].x0 - geom.rightX0) > tol) return null;
    }
    return { left: mergeSide(row, leftCells), right: mergeSide(row, rightCells) };
  }

  /** 双栏页：把同一水平行的左右两栏拆开，先读完左栏再读右栏；通栏元素作为分节。 */
  function reflowTwoColumns(rows, pageW) {
    var bothCount = 0, leftOnly = 0, rightOnly = 0;
    var mid0 = pageW / 2;
    for (var i = 0; i < rows.length; i++) {
      var r0 = rows[i];
      if (splitTwoColumnRow(r0, pageW)) { bothCount++; continue; }
      var rw0 = r0.x1 - r0.x0;
      if (rw0 > pageW * 0.18) {
        if (r0.x1 <= mid0 + pageW * 0.03) leftOnly++;
        else if (r0.x0 >= mid0 - pageW * 0.03) rightOnly++;
      }
    }
    if (!(bothCount >= 3 || (leftOnly >= 3 && rightOnly >= 3))) return rows;
    var mid = pageW / 2, band = pageW * 0.06;
    var leftXs = [], rightXs = [];
    for (var g = 0; g < rows.length; g++) {
      var rg = rows[g], gw = rg.x1 - rg.x0;
      if (gw < pageW * 0.08) continue;
      if (rg.x0 < mid - band && rg.x1 <= mid + band) leftXs.push(rg.x0);
      else if (rg.x0 >= mid - band && rg.x1 > mid + band) rightXs.push(rg.x0);
    }
    var geom = leftXs.length && rightXs.length
      ? { leftX0: medianNum(leftXs), rightX0: medianNum(rightXs) } : null;
    var out = [], L = [], R = [];
    function flush() {
      for (var a = 0; a < L.length; a++) out.push(L[a]);
      for (var b = 0; b < R.length; b++) out.push(R[b]);
      L = []; R = [];
    }
    for (var k = 0; k < rows.length; k++) {
      var row = rows[k];
      // 宽松阈值：右栏末行很短（如 “sentence.”）也要能正确归到右栏
      var sp = splitTwoColumnRow(row, pageW, 0.04, geom);
      if (sp) {
        sp.left.col = 'L'; sp.right.col = 'R';
        L.push(sp.left); R.push(sp.right);
        continue;
      }
      if (row.x0 < mid - pageW * 0.03 && row.x1 > mid + pageW * 0.03) {
        row.col = '';
        flush();
        out.push(row);
      } else if (row.x1 <= mid + pageW * 0.03) {
        row.col = 'L'; L.push(row);
      } else {
        row.col = 'R'; R.push(row);
      }
    }
    flush();
    return out;
  }

  // ---------------- 页眉 / 页脚 / 页码 ----------------

  function isEdgeBand(row, pageH) {
    return row.y0 <= pageH * 0.105 || row.y1 >= pageH * 0.895;
  }

  function countRepeatedPages(freq, key) {
    var m = freq[key];
    return m ? Object.keys(m).length : 0;
  }

  function shouldDropEdgeRow(row, pg, freq, repeatMin, totalPages, bodySize) {
    var t = String(row.text || '').trim();
    if (!t) return false;
    if (isEdgeBand(row, pg.height)) {
      if (PAGE_NUM_RE.test(t)) return true;
      // 大字号行是标题（如每页/每节开头的「Section 1」「Section 2」），即使数字归一化后文本重复也不当页眉页脚
      if (row.fontSize >= bodySize * 1.12) return false;
      var key = normalizeKey(t);
      if (totalPages >= 3 && t.length <= 120 && countRepeatedPages(freq, key) >= repeatMin) return true;
      // 页边小字号行（页眉 / 页脚 / 期刊信息等），明显小于正文字号
      if (t.length <= 120 && row.fontSize < bodySize * 0.86) return true;
      return false;
    }
    // 不在页边：单独一行很小字号的纯页码，且位于页面上/下部
    if (t.length <= 8 && PAGE_NUM_RE.test(t) && row.fontSize < bodySize * 0.95
      && (row.y0 < pg.height * 0.3 || row.y1 > pg.height * 0.7)) return true;
    return false;
  }

  // ---------------- 块分类 ----------------

  function isCodeLine(line) {
    // 等宽字体判定：中文内嵌字体有时也被 pdf.js 标成 monospace，所以要求正文以 ASCII 为主（中文行不算代码）
    var mono = isMonoFamily(line.family) || line.monoRatio >= 0.75;
    if (!mono) return false;
    var t = String(line.text || '');
    var ascii = (t.match(/[\x20-\x7e]/g) || []).length;
    var nonSpace = t.replace(/\s+/g, '').length;
    if (!nonSpace) return false;
    return ascii / nonSpace >= 0.72;
  }

  function splitHeadingLevel(line, bodySize) {
    var ratio = (line.fontSize || 0) / (bodySize || 10);
    if (ratio < 1.12) return 0;
    var t = String(line.text || '').trim();
    if (!t || t.length > 200) return 0;
    if (/[。；，、,;]$/.test(t)) return 0;
    if (/[.]$/.test(t) && !/\d+\.$/.test(t) && t.length > 80) return 0;
    if (ratio >= 1.7) return 1;
    if (ratio >= 1.3) return 2;
    if (ratio >= 1.13) return 3;
    return 4;
  }

  function matchListItem(line) {
    var t = String(line.text || '').trim();
    if (!t) return null;
    var m = t.match(/^([•·▪◦‣∙●○■□◆◇\-–—*])\s+(.*)$/);
    if (m) return { ordered: false, num: null, marker: m[1], rest: m[2] };
    m = t.match(/^(\d{1,3})[.)、]\s*(.+)$/);
    if (m) return { ordered: true, num: parseInt(m[1], 10), marker: m[1] + '.', rest: m[2] };
    m = t.match(/^([①-⑳])\s*(.+)$/);
    if (m) return { ordered: true, num: null, marker: m[1], rest: m[2] };
    m = t.match(/^([一二三四五六七八九十百]{1,3})[、.]\s*(.+)$/);
    if (m) return { ordered: true, num: null, marker: m[1], rest: m[2] };
    m = t.match(/^[（(]\s*(\d{1,3})\s*[)）]\s*(.+)$/);
    if (m) return { ordered: true, num: parseInt(m[1], 10), marker: '(' + m[1] + ')', rest: m[2] };
    return null;
  }

  /**
   * 检测从 start 行开始的连续多列对齐行 → 表格。
   * 用一系列行中 cell 最多的一行的各 cell 左边界作为列锚，逐行把 cell 映射到列（左边界对齐）。
   */
  function tryReadTable(lines, start) {
    var first = lines[start];
    if (!first || first.cells.length < 2) return null;
    var end = start + 1;
    while (end < lines.length) {
      var r = lines[end];
      if (!r || r.cells.length < 2) break;
      var prev = lines[end - 1];
      var gap = r.y0 - prev.y1;
      if (gap > Math.max(r.fontSize || 10, 8) * 3) break;
      end++;
    }
    if (end - start < 2) return null;
    var rows = lines.slice(start, end);
    var maxCols = 0;
    var refRow = null;
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].cells.length > maxCols) { maxCols = rows[i].cells.length; refRow = rows[i]; }
    }
    if (maxCols < 2 || maxCols > 12) return null;
    var anchors = refRow.cells.map(function (c) { return c.x0; });
    var tol = Math.max(6, (refRow.fontSize || 10) * 1.3);
    var matrix = [];
    for (var k = 0; k < rows.length; k++) {
      var row = rows[k];
      if (row.cells.length > maxCols) break;
      var filled = new Array(maxCols);
      for (var q = 0; q < maxCols; q++) filled[q] = '';
      var used = {};
      var ok = true;
      for (var ci = 0; ci < row.cells.length; ci++) {
        var c = row.cells[ci];
        var best = -1, bestD = Infinity;
        for (var ai = 0; ai < anchors.length; ai++) {
          var d = Math.abs(c.x0 - anchors[ai]);
          if (d < bestD) { bestD = d; best = ai; }
        }
        if (bestD > tol * 1.6 || used[best]) { ok = false; break; }
        used[best] = true;
        filled[best] = c.text.trim();
      }
      if (!ok) break;
      matrix.push(filled);
    }
    if (matrix.length < 2) return null;
    var nonEmptyCols = 0;
    for (var col = 0; col < maxCols; col++) {
      for (var ri = 0; ri < matrix.length; ri++) {
        if (matrix[ri][col]) { nonEmptyCols++; break; }
      }
    }
    if (nonEmptyCols < 2) return null;
    return { rows: matrix, cols: maxCols, next: start + matrix.length };
  }

  function readListBlock(lines, start, bodySize) {
    var first = lines[start];
    var firstItem = matchListItem(first);
    if (!firstItem) return null;
    var ordered = !!firstItem.ordered;
    var items = [];
    var minX0 = first.x0;
    var baseFont = first.fontSize || 10;
    var i = start;
    while (i < lines.length) {
      var line = lines[i];
      if (!line || !line.text || !line.text.trim()) break;
      if (i > start && splitHeadingLevel(line, bodySize)) break;
      var li = matchListItem(line);
      if (li) {
        if (!!li.ordered !== ordered) break;
        if (line.x0 < minX0) minX0 = line.x0;
        items.push({ li: li, lines: [line], x0: line.x0 });
        i++;
        continue;
      }
      if (isCodeLine(line)) break;
      if (splitHeadingLevel(line, bodySize)) break;
      if (line.cells.length >= 2) break;
      var prevItem = items[items.length - 1];
      var prevLine = prevItem.lines[prevItem.lines.length - 1];
      var gap = line.y0 - prevLine.y1;
      var unit = Math.max(line.fontSize || 10, 1);
      var isCont = line.x0 >= minX0 - 1 && gap <= unit * 1.8;
      if (isCont && endsSentence(prevLine.text) && line.x0 <= minX0 + 1 && gap > unit * 0.5) isCont = false;
      if (!isCont) break;
      prevItem.lines.push(line);
      i++;
    }
    if (!items.length) return null;
    var mdLines = [];
    var counter = 0;
    for (var k = 0; k < items.length; k++) {
      var it = items[k];
      var indent = Math.max(0, Math.min(3, Math.round((it.x0 - minX0) / (baseFont * 1.4))));
      // 首行使用去掉列表标记后的正文，避免出现「1. 1. xxx」；续行依次拼回
      var text = it.li && it.li.rest ? it.li.rest : '';
      for (var mi = 1; mi < it.lines.length; mi++) {
        text = joinInline(text, it.lines[mi].text.trim());
      }
      var prefix;
      if (ordered) {
        counter++;
        prefix = (it.li.num && it.li.num > 0 ? String(it.li.num) : String(counter)) + '. ';
      } else {
        prefix = '- ';
      }
      mdLines.push(new Array(indent + 1).join('  ') + prefix + text);
    }
    return { block: { type: 'list', md: mdLines.join('\n'), itemCount: items.length }, next: i };
  }

  /** 正文左边界：取出现次数最多的行首 x（容差 1.5pt），避免段首缩进行 / 悬挂缩进行干扰。 */
  function findBodyLeft(lines) {
    var buckets = {};
    for (var i = 0; i < lines.length; i++) {
      var k = Math.round(lines[i].x0 / 1.5) * 1.5;
      buckets[k] = (buckets[k] || 0) + 1;
    }
    var bestV = lines[0].x0, bestN = -1;
    Object.keys(buckets).forEach(function (k) {
      var v = parseFloat(k), n = buckets[k];
      if (n > bestN || (n === bestN && v < bestV)) { bestN = n; bestV = v; }
    });
    return bestV;
  }

  /**
   * 估计页面正文行距（相邻基线间距的中位数），用于自适应判断「同一段折行」与「段间距」，
   * 这样行距偏大（1.5~2 倍）的文档也不会被误拆成一行一段。
   */
  function estimateLinePitch(rows, bodySize) {
    var ds = [];
    for (var i = 1; i < rows.length; i++) {
      var a = rows[i - 1], b = rows[i];
      if ((a.col || '') !== (b.col || '')) continue;
      var fa = a.fontSize || 0, fb = b.fontSize || 0;
      if (fa < bodySize * 0.85 || fb < bodySize * 0.85) continue;
      if (fa > bodySize * 1.15 || fb > bodySize * 1.15) continue;
      if (typeof a.cy !== 'number' || typeof b.cy !== 'number') continue;
      var d = b.cy - a.cy;
      if (d > bodySize * 0.7 && d < bodySize * 3.2) ds.push(d);
    }
    if (ds.length < 3) return 0;
    ds.sort(function (x, y) { return x - y; });
    return ds[Math.floor(ds.length / 2)];
  }

  /**
   * 段落块：同一段内被排版折成多行的句子拼回整句（中文不插空格、英文补空格、行尾断词去连字符），
   * 只在真正的段落边界切分：明显段间距 / 段首缩进 / 句末且上一行未排满。跨页、跨栏的续接由 stitchFlow 处理。
   * 返回段落对象数组：{ text, firstIndented, lastFull }。
   */
  function joinParagraphs(lines, pitch) {
    var cleaned = lines.filter(function (l) { return l && l.text && l.text.trim(); });
    if (!cleaned.length) return [];
    var maxX1 = -Infinity;
    for (var i = 0; i < cleaned.length; i++) {
      if (cleaned[i].x1 > maxX1) maxX1 = cleaned[i].x1;
    }
    var bodyLeft = findBodyLeft(cleaned);
    var paras = [];
    var cur = null;
    function startPara(line) {
      cur = { text: line.text.trim(), first: line, last: line };
    }
    startPara(cleaned[0]);
    for (var k = 1; k < cleaned.length; k++) {
      var ln = cleaned[k], prev = cleaned[k - 1];
      var unit = Math.max(prev.fontSize || 0, ln.fontSize || 0, prev.h || 0, ln.h || 0, 1);
      var gapY = ln.y0 - prev.y1;
      var dy = (typeof ln.cy === 'number' && typeof prev.cy === 'number') ? (ln.cy - prev.cy) : 0;
      var indented = ln.x0 - bodyLeft > Math.max(2, unit * 1.0);
      var bigGap = pitch && dy > 0 ? (dy > pitch * 1.36) : (gapY > unit * 1.55);
      var prevEnds = endsSentence(cur.text);
      var prevShort = prev.x1 < maxX1 - Math.max(2, unit * 1.3);
      var newPara = bigGap || indented || (prevEnds && prevShort);
      if (newPara) {
        paras.push(cur);
        startPara(ln);
        continue;
      }
      cur.text = joinInline(cur.text, ln.text.trim());
      cur.last = ln;
    }
    if (cur) paras.push(cur);
    var out = [];
    for (var j = 0; j < paras.length; j++) {
      var p = paras[j];
      var fUnit = Math.max(p.first.fontSize || 0, p.first.h || 0, 1);
      var lUnit = Math.max(p.last.fontSize || 0, p.last.h || 0, 1);
      var text = p.text.replace(/[ \t]{2,}/g, ' ').trim();
      if (!text) continue;
      out.push({
        text: text,
        firstIndented: p.first.x0 - bodyLeft > Math.max(2, fUnit * 1.0),
        lastFull: p.last.x1 >= maxX1 - Math.max(2, lUnit * 1.3)
      });
    }
    return out;
  }

  function buildBlocks(lines, pg, bodySize, stats, pitch) {
    var blocks = [];
    var i = 0;
    var n = lines.length;
    while (i < n) {
      var line = lines[i];
      if (!line || !line.text || !line.text.trim()) { i++; continue; }

      // 1) 代码块
      if (isCodeLine(line)) {
        var codeLines = [line];
        var cj = i + 1;
        while (cj < n) {
          var cn = lines[cj];
          if (!isCodeLine(cn)) break;
          var cg = cn.y0 - codeLines[codeLines.length - 1].y1;
          if (cg > Math.max(cn.fontSize || 9, 8) * 3.2) break;
          codeLines.push(cn);
          cj++;
        }
        blocks.push({ type: 'code', lines: codeLines });
        stats.codeBlocks++;
        i = cj;
        continue;
      }

      // 2) 标题（连续同级别同字号标题行合并）
      var hLevel = splitHeadingLevel(line, bodySize);
      if (hLevel) {
        var hText = line.text.trim();
        var hEnd = i + 1;
        while (hEnd < n) {
          var hl = lines[hEnd];
          if (splitHeadingLevel(hl, bodySize) !== hLevel) break;
          if (Math.abs((hl.fontSize || 0) - (line.fontSize || 0)) > 0.6) break;
          var hGap = hl.y0 - lines[hEnd - 1].y1;
          if (hGap > Math.max(hl.fontSize || 10, 8) * 1.2) break;
          hText = joinInline(hText, hl.text.trim());
          hEnd++;
        }
        blocks.push({ type: 'heading', level: hLevel, text: hText });
        stats.headings++;
        i = hEnd;
        continue;
      }

      // 3) 表格
      var tbl = tryReadTable(lines, i);
      if (tbl) {
        blocks.push({ type: 'table', rows: tbl.rows, cols: tbl.cols });
        stats.tables++;
        i = tbl.next;
        continue;
      }

      // 4) 列表
      if (matchListItem(line)) {
        var lb = readListBlock(lines, i, bodySize);
        if (lb) {
          blocks.push(lb.block);
          stats.lists++;
          stats.listItems += lb.block.itemCount;
          i = lb.next;
          continue;
        }
      }

      // 5) 正文段落（分栏页面按栏拆开，避免左右栏共用同一段落块导致行宽判断错乱）
      var pCol = line.col || '';
      var pj = i + 1;
      while (pj < n) {
        var pl = lines[pj];
        if (!pl || !pl.text || !pl.text.trim()) { pj++; continue; }
        if ((pl.col || '') !== pCol) break;
        if (isCodeLine(pl)) break;
        if (splitHeadingLevel(pl, bodySize)) break;
        if (matchListItem(pl)) break;
        if (tryReadTable(lines, pj)) break;
        pj++;
      }
      var paras = joinParagraphs(lines.slice(i, pj), pitch);
      if (paras.length) {
        blocks.push({ type: 'paragraph', paragraphs: paras });
        stats.paragraphs += paras.length;
      }
      i = pj;
    }
    return blocks;
  }

  // ---------------- Markdown 渲染 ----------------

  function escapeTableCell(s) {
    return String(s == null ? '' : s).replace(/\|/g, '\\|').replace(/\n+/g, '<br>').trim();
  }

  function tableToMarkdown(rows) {
    if (!rows || !rows.length) return '';
    var cols = 0;
    rows.forEach(function (r) { if (r.length > cols) cols = r.length; });
    function pad(r) {
      var a = r.map(escapeTableCell);
      while (a.length < cols) a.push('');
      return '| ' + a.join(' | ') + ' |';
    }
    var out = [pad(rows[0])];
    var sep = [];
    for (var i = 0; i < cols; i++) sep.push('---');
    out.push('| ' + sep.join(' | ') + ' |');
    for (var k = 1; k < rows.length; k++) out.push(pad(rows[k]));
    return out.join('\n');
  }

  function codeBlockToMarkdown(lines) {
    var left = Infinity;
    lines.forEach(function (l) { if (l.x0 < left) left = l.x0; });
    var baseFont = lines[0].fontSize || 9;
    var out = lines.map(function (l) {
      var charW = Math.max(1, (l.fontSize || baseFont) * 0.6);
      var spaces = Math.max(0, Math.min(40, Math.round((l.x0 - left) / charW)));
      return new Array(spaces + 1).join(' ') + l.text.trim();
    });
    var body = out.join('\n');
    var fence = body.indexOf('```') >= 0 ? '````' : '```';
    return fence + '\n' + body + '\n' + fence;
  }

  function blockToMarkdown(b) {
    if (!b) return '';
    if (b.type === 'heading') {
      return new Array(Math.min(6, b.level) + 1).join('#') + ' ' + b.text;
    }
    if (b.type === 'paragraph') {
      return (b.paragraphs || []).map(function (p) { return p.text; }).join('\n\n');
    }
    if (b.type === 'list') return b.md || '';
    if (b.type === 'table') return tableToMarkdown(b.rows);
    if (b.type === 'code') return codeBlockToMarkdown(b.lines);
    if (b.type === 'note') return b.text || '';
    return '';
  }

  function blocksToMarkdown(blocks) {
    var parts = [];
    for (var i = 0; i < blocks.length; i++) {
      var md = blockToMarkdown(blocks[i]);
      if (md) parts.push(md);
    }
    return parts.join('\n\n');
  }

  // ---------------- 跨页 / 跨栏续接 ----------------

  function isEmptyBlock(b) {
    if (!b) return true;
    if (b.type === 'paragraph') return !b.paragraphs || !b.paragraphs.length;
    return false;
  }

  /**
   * 把后一个块接到前一个块上（用于跨页、跨栏时长句 / 长段被版面切断的情况）。
   * 返回 true 表示已合并；若后一块仍有剩余段落会被保留。
   */
  function tryMergeAdjacent(prev, cur, stats) {
    if (!prev || !cur) return false;
    // 段落 + 段落：上一段末尾没说完，或上一段最后一行是满行且下一段无首行缩进 → 同一段跨页 / 跨栏续接
    if (prev.type === 'paragraph' && cur.type === 'paragraph') {
      var a = prev.paragraphs[prev.paragraphs.length - 1];
      var b = cur.paragraphs[0];
      if (!a || !b) return false;
      var cont = !endsSentence(a.text) || (!b.firstIndented && a.lastFull);
      if (!cont) return false;
      a.text = joinInline(a.text, b.text).replace(/[ \t]{2,}/g, ' ').trim();
      a.lastFull = b.lastFull;
      stats.paragraphs--;
      if (cur.paragraphs.length > 1) cur.paragraphs = cur.paragraphs.slice(1);
      else cur.paragraphs = [];
      return true;
    }
    // 标题 + 标题：长标题跨页折断
    if (prev.type === 'heading' && cur.type === 'heading') {
      if (prev.level !== cur.level) return false;
      if (endsSentence(prev.text)) return false;
      prev.text = joinInline(prev.text, cur.text);
      stats.headings--;
      cur._merged = true;
      return true;
    }
    // 列表 + 段落：列表项跨页续行被拆成了普通段落 → 接回最后一个列表项
    if (prev.type === 'list' && cur.type === 'paragraph') {
      var fp = cur.paragraphs[0];
      if (!fp || fp.firstIndented) return false;
      var lines = String(prev.md || '').split('\n');
      if (!lines.length) return false;
      var lastLine = lines[lines.length - 1];
      if (endsSentence(lastLine)) return false;
      lines[lines.length - 1] = joinInline(lastLine, fp.text);
      prev.md = lines.join('\n');
      stats.paragraphs--;
      if (cur.paragraphs.length > 1) cur.paragraphs = cur.paragraphs.slice(1);
      else cur.paragraphs = [];
      return true;
    }
    return false;
  }

  /**
   * 按阅读顺序拼接各页块。页标记（pagebreak）若正好落在被合并的跨页块中则省略，避免把一句话切开；
   * 未合并的页边界保留 `<!-- 第 N 页 -->`。
   */
  function stitchFlow(flow, stats) {
    var out = [];
    var pending = [];
    function flushPending() {
      for (var i = 0; i < pending.length; i++) out.push(pending[i]);
      pending = [];
    }
    for (var k = 0; k < flow.length; k++) {
      var item = flow[k];
      if (item.type === 'pagebreak') { pending.push(item); continue; }
      var prev = out.length ? out[out.length - 1] : null;
      if (prev && prev.type !== 'pagebreak' && prev.type !== 'note'
        && prev.type !== 'table' && prev.type !== 'code' && !prev._merged
        && tryMergeAdjacent(prev, item, stats)) {
        var consumed = isEmptyBlock(item) || item._merged;
        if (consumed) {
          pending = [];
        } else {
          flushPending();
          out.push(item);
        }
        continue;
      }
      flushPending();
      out.push(item);
    }
    flushPending();
    return out;
  }

  function renderFlow(out, total) {
    var parts = [];
    for (var i = 0; i < out.length; i++) {
      var b = out[i];
      if (b.type === 'pagebreak') {
        if (total > 1) parts.push('<!-- 第 ' + b.pageNum + ' 页 -->');
        continue;
      }
      var md = blockToMarkdown(b);
      if (md) parts.push(md);
    }
    return parts.join('\n\n');
  }

  // ---------------- 正文字号 ----------------

  function computeBodySize(pageInfos) {
    var buckets = {};
    pageInfos.forEach(function (pg) {
      pg.rows.forEach(function (r) {
        var len = String(r.text || '').replace(/\s+/g, '').length;
        if (!len) return;
        var key = (Math.round(r.fontSize * 2) / 2).toFixed(1);
        buckets[key] = (buckets[key] || 0) + len;
      });
    });
    var keys = Object.keys(buckets).sort(function (a, b) { return buckets[b] - buckets[a]; });
    if (!keys.length) return 11;
    return parseFloat(keys[0]);
  }

  // ---------------- 主入口 ----------------

  async function convert(pdfDoc, opts) {
    opts = opts || {};
    var total = pdfDoc.numPages;
    var progress = typeof opts.onProgress === 'function' ? opts.onProgress : function () {};
    var pageInfos = [];
    for (var pn = 1; pn <= total; pn++) {
      progress(pn - 1, total, '正在读取第 ' + pn + ' / ' + total + ' 页文字层…');
      var page = await pdfDoc.getPage(pn);
      var info = await collectPageRows(page);
      info.pageNum = pn;
      pageInfos.push(info);
    }
    await new Promise(function (r) { setTimeout(r, 0); });

    var bodySize = computeBodySize(pageInfos);

    // 页眉 / 页脚跨页重复统计
    var freq = {};
    pageInfos.forEach(function (pg) {
      pg.rows.forEach(function (r) {
        if (!isEdgeBand(r, pg.height)) return;
        var t = String(r.text || '').trim();
        if (!t || t.length > 120) return;
        var key = normalizeKey(t);
        if (!freq[key]) freq[key] = {};
        freq[key][pg.pageNum] = true;
      });
    });
    var repeatMin = total >= 3 ? Math.max(2, Math.ceil(total * 0.5)) : Infinity;

    var stats = {
      pages: total, textPages: 0, emptyPages: [],
      headings: 0, paragraphs: 0, lists: 0, listItems: 0,
      tables: 0, codeBlocks: 0, chars: 0,
      headersRemoved: 0, bodySize: bodySize, noText: false
    };
    var flow = [];

    for (var pi = 0; pi < pageInfos.length; pi++) {
      var pg = pageInfos[pi];
      progress(pi, total, '正在解析第 ' + pg.pageNum + ' / ' + total + ' 页版面（标题 / 表格 / 列表 / 段落）…');
      var kept = [];
      for (var ri = 0; ri < pg.rows.length; ri++) {
        var row = pg.rows[ri];
        if (shouldDropEdgeRow(row, pg, freq, repeatMin, total, bodySize)) { stats.headersRemoved++; continue; }
        kept.push(row);
      }
      var ordered = reflowTwoColumns(kept, pg.width);
      var pitch = estimateLinePitch(ordered, bodySize);
      var blocks = buildBlocks(ordered, pg, bodySize, stats, pitch);
      if (blocksToMarkdown(blocks).trim()) stats.textPages++;
      else stats.emptyPages.push(pg.pageNum);
      flow.push({ type: 'pagebreak', pageNum: pg.pageNum });
      if (!blocks.length) {
        if (total > 1) flow.push({ type: 'note', text: '> [本页没有可提取的文字（可能是空白页 / 纯图片页 / 扫描页）]' });
      } else {
        for (var bi = 0; bi < blocks.length; bi++) flow.push(blocks[bi]);
      }
      await new Promise(function (r) { setTimeout(r, 0); });
    }

    // 跨页 / 跨栏的段落、标题、列表项续接，避免一句话被页边界或栏边界切断
    var outFlow = stitchFlow(flow, stats);
    var markdown = renderFlow(outFlow, total).replace(/\n{3,}/g, '\n\n').trim();
    if (markdown) markdown += '\n';
    stats.chars = markdown.length;
    stats.noText = stats.textPages === 0;
    progress(total, total, '转换完成');
    return { markdown: markdown, stats: stats, bodySize: bodySize };
  }

  global.PdfToMarkdown = {
    convert: convert,
    _internals: {
      isCjkChar: isCjkChar,
      joinInline: joinInline,
      collectItems: collectItems,
      collectPageRows: collectPageRows,
      reflowTwoColumns: reflowTwoColumns,
      buildRows: buildRows,
      splitHeadingLevel: splitHeadingLevel,
      matchListItem: matchListItem,
      isCodeLine: isCodeLine,
      tryReadTable: tryReadTable,
      joinParagraphs: joinParagraphs,
      codeBlockToMarkdown: codeBlockToMarkdown,
      tableToMarkdown: tableToMarkdown
    }
  };
})(window);
