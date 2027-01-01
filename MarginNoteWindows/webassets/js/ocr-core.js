/*!
 * PaddleOCR（PP-OCRv4）纯 JS 推理管线
 *   1) 文本检测：DB 模型（det.onnx）→ 概率图 → 连通域（含主方向）→ 旋转矩形 → unclip 外扩
 *   2) 文字识别：CRNN + CTC 贪心解码（rec.onnx + ppocr_keys_v1.txt）
 *
 * 只依赖外部传入的 onnxruntime-web 实例，不使用 OpenCV / WebGL，
 * 因此可以在 Web Worker 中运行，且对 Android WebView 友好。
 */
(function (global) {
  'use strict';

  // 可在 create() 时通过 opts.cfg 覆盖，便于按场景微调
  var cfg = {
    detMaxSide: 1024,    // 检测输入最长边上限（单块）
    detMinSide: 720,     // 小图放大到该边长，便于识别小字号文字
    detTile: 1024,       // 大图分块检测的块边长（保留原始分辨率，避免小字被压糊）
    maxDetTiles: 4,      // 分块数量上限，控制推理耗时
    detThresh: 0.3,      // DB 概率图二值化阈值
    boxThresh: 0.6,      // 文本框平均置信度阈值
    unclipRatio: 1.6,    // 文本框外扩比例（DB 输出比真实文字略小）
    minBox: 3,           // 检测阶段最小框边长（像素）
    skewThreshold: 0.02, // 小于该角度（弧度）视为水平，避免无谓的重采样
    recHeight: 48,       // 识别模型输入高度
    recMaxW: 4096,       // 识别输入宽度上限（超长行等比缩小）
    recMinW: 16,
    recBgr: true,        // 识别模型输入通道顺序（PaddleOCR 训练用 BGR）
    recMean: 0.5,        // 识别模型归一化均值
    recStd: 0.5,         // 识别模型归一化标准差
    detBgr: true         // 检测模型输入通道顺序
  };

  var DET_MEAN = [0.485, 0.456, 0.406];
  var DET_STD = [0.229, 0.224, 0.225];

  // ------------------------------------------------------------------ 图像基础操作

  /** RGBA 双线性缩放 */
  function resizeRGBA(src, sw, sh, dw, dh) {
    var out = new Uint8ClampedArray(dw * dh * 4);
    var sx = sw / dw, sy = sh / dh;
    for (var y = 0; y < dh; y++) {
      var fy = (y + 0.5) * sy - 0.5;
      if (fy < 0) fy = 0;
      if (fy > sh - 1) fy = sh - 1;
      var y0 = Math.floor(fy);
      var y1 = Math.min(sh - 1, y0 + 1);
      var wy = fy - y0;
      for (var x = 0; x < dw; x++) {
        var fx = (x + 0.5) * sx - 0.5;
        if (fx < 0) fx = 0;
        if (fx > sw - 1) fx = sw - 1;
        var x0 = Math.floor(fx);
        var x1 = Math.min(sw - 1, x0 + 1);
        var wx = fx - x0;
        var i00 = (y0 * sw + x0) * 4, i01 = (y0 * sw + x1) * 4;
        var i10 = (y1 * sw + x0) * 4, i11 = (y1 * sw + x1) * 4;
        var o = (y * dw + x) * 4;
        for (var c = 0; c < 3; c++) {
          var a = src[i00 + c] + (src[i01 + c] - src[i00 + c]) * wx;
          var b = src[i10 + c] + (src[i11 + c] - src[i10 + c]) * wx;
          out[o + c] = a + (b - a) * wy;
        }
        out[o + 3] = 255;
      }
    }
    return out;
  }

  /**
   * 从原图按旋转矩形采样并缩放到 dw×dh（一次双线性完成裁剪 + 缩放 + 纠偏）。
   * box 坐标以像素中心为整数坐标，angle 为弧度。
   */
  function sampleRect(src, W, H, cx, cy, w, h, angle, dw, dh) {
    var out = new Uint8ClampedArray(dw * dh * 4);
    var ca = Math.cos(angle), sa = Math.sin(angle);
    var du = w / dw, dv = h / dh;
    var halfW = w / 2, halfH = h / 2;
    for (var j = 0; j < dh; j++) {
      var v = (j + 0.5) * dv - halfH;
      for (var i = 0; i < dw; i++) {
        var u = (i + 0.5) * du - halfW;
        var x = cx + u * ca - v * sa;
        var y = cy + u * sa + v * ca;
        if (x < 0) x = 0;
        if (x > W - 1) x = W - 1;
        if (y < 0) y = 0;
        if (y > H - 1) y = H - 1;
        var x0 = Math.floor(x), y0 = Math.floor(y);
        var x1 = x0 < W - 1 ? x0 + 1 : x0;
        var y1 = y0 < H - 1 ? y0 + 1 : y0;
        var wx = x - x0, wy = y - y0;
        var i00 = (y0 * W + x0) * 4, i01 = (y0 * W + x1) * 4;
        var i10 = (y1 * W + x0) * 4, i11 = (y1 * W + x1) * 4;
        var o = (j * dw + i) * 4;
        for (var c = 0; c < 3; c++) {
          var a = src[i00 + c] + (src[i01 + c] - src[i00 + c]) * wx;
          var b = src[i10 + c] + (src[i11 + c] - src[i10 + c]) * wx;
          out[o + c] = a + (b - a) * wy;
        }
        out[o + 3] = 255;
      }
    }
    return out;
  }

  /** RGBA → CHW Float32，可按 BGR 顺序并做均值方差归一化 */
  function toCHW(rgba, w, h, mean, std, bgr) {
    var plane = w * h;
    var out = new Float32Array(3 * plane);
    var c0 = bgr ? 2 : 0, c2 = bgr ? 0 : 2;
    var m0 = mean[0], m1 = mean[1], m2 = mean[2];
    var s0 = std[0], s1 = std[1], s2 = std[2];
    for (var i = 0, p = 0; i < plane; i++, p += 4) {
      out[i] = (rgba[p + c0] / 255 - m0) / s0;
      out[plane + i] = (rgba[p + 1] / 255 - m1) / s1;
      out[2 * plane + i] = (rgba[p + c2] / 255 - m2) / s2;
    }
    return out;
  }

  // ------------------------------------------------------------------ 文本检测

  function detResize(w, h) {
    var maxSide = Math.max(w, h);
    var scale = 1;
    if (maxSide > cfg.detMaxSide) {
      scale = cfg.detMaxSide / maxSide;
    } else if (maxSide < cfg.detMinSide) {
      scale = Math.min(2.5, cfg.detMinSide / maxSide);
    }
    var nw = Math.max(32, Math.ceil((w * scale) / 32) * 32);
    var nh = Math.max(32, Math.ceil((h * scale) / 32) * 32);
    return { w: nw, h: nh };
  }

  /**
   * 概率图 → 文本框。
   * 8 邻域连通域代替 OpenCV findContours；对每个连通域用二阶矩求文字行方向，
   * 得到旋转矩形（对应 OpenCV minAreaRect），再按 DB 论文 unclip 外扩。
   * 该方向用于识别阶段把倾斜文字仿射拉正，扫描件轻微歪斜也能识别。
   */
  function probToBoxes(prob, nw, nh, sx, sy, srcW, srcH) {
    var mask = new Uint8Array(nw * nh);
    for (var i = 0; i < mask.length; i++) mask[i] = prob[i] >= cfg.detThresh ? 1 : 0;

    var stack = new Int32Array(nw * nh);
    var pts = new Int32Array(nw * nh);
    var boxes = [];

    for (var y = 0; y < nh; y++) {
      for (var x = 0; x < nw; x++) {
        var idx = y * nw + x;
        if (mask[idx] !== 1) continue;

        // 迭代式深度优先，避免递归过深
        var sp = 0, count = 0, probSum = 0;
        stack[sp++] = idx;
        mask[idx] = 2;
        var minX = x, maxX = x, minY = y, maxY = y;
        var sumX = 0, sumY = 0, sumXX = 0, sumYY = 0, sumXY = 0;

        while (sp > 0) {
          var cur = stack[--sp];
          var cy = (cur / nw) | 0;
          var cx = cur - cy * nw;
          pts[count++] = cur;
          probSum += prob[cur];
          sumX += cx; sumY += cy;
          sumXX += cx * cx; sumYY += cy * cy; sumXY += cx * cy;
          if (cx < minX) minX = cx;
          if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy;
          if (cy > maxY) maxY = cy;
          var y0 = cy > 0 ? cy - 1 : cy, y1 = cy < nh - 1 ? cy + 1 : cy;
          var x0 = cx > 0 ? cx - 1 : cx, x1 = cx < nw - 1 ? cx + 1 : cx;
          for (var yy = y0; yy <= y1; yy++) {
            for (var xx = x0; xx <= x1; xx++) {
              var ni = yy * nw + xx;
              if (mask[ni] === 1) {
                mask[ni] = 2;
                stack[sp++] = ni;
              }
            }
          }
        }

        if (count < 4) continue;
        if (probSum / count < cfg.boxThresh) continue;
        var bw = maxX - minX + 1, bh = maxY - minY + 1;
        if (bw < cfg.minBox || bh < cfg.minBox) continue;

        // 二阶矩求主轴方向
        var mx = sumX / count, my = sumY / count;
        var varX = sumXX / count - mx * mx;
        var varY = sumYY / count - my * my;
        var covXY = sumXY / count - mx * my;
        var theta = 0.5 * Math.atan2(2 * covXY, varX - varY); // (-π/2, π/2]

        // 竖直排版（文字从上到下）：把主方向转到水平，再多旋转 ±90° 使其可被行模型识别
        var vertical = false;
        if (theta > Math.PI / 4 || theta < -Math.PI / 4) {
          vertical = true;
          theta = theta > 0 ? theta - Math.PI / 2 : theta + Math.PI / 2;
        }
        if (Math.abs(theta) < cfg.skewThreshold) theta = 0;

        var ca = Math.cos(theta), sa = Math.sin(theta);

        // 沿主方向 / 垂直方向求包围矩形
        var minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
        for (var k = 0; k < count; k++) {
          var p = pts[k];
          var py = (p / nw) | 0;
          var px = p - py * nw;
          var pu = px * ca + py * sa;
          var pv = -px * sa + py * ca;
          if (pu < minU) minU = pu;
          if (pu > maxU) maxU = pu;
          if (pv < minV) minV = pv;
          if (pv > maxV) maxV = pv;
        }
        var rw = maxU - minU + 1, rh = maxV - minV + 1;
        // 旋转后的形状过“方”时方向估计不可靠，回退到轴对齐矩形
        if (!vertical && rw / rh < 1.2) {
          theta = 0; ca = 1; sa = 0;
          rw = bw; rh = bh;
          minU = minX; maxU = maxX; minV = minY; maxV = maxY;
        }

        // unclip：按 DB 论文的偏移量把缩小的文本核扩回真实文字区域
        var d = (rw * rh * cfg.unclipRatio) / (2 * (rw + rh));
        rw += 2 * d;
        rh += 2 * d;
        // 矩形中心（det 像素坐标，像素中心为整数）
        var uc = (minU + maxU) / 2, vc = (minV + maxV) / 2;
        var dcx = uc * ca - vc * sa;
        var dcy = uc * sa + vc * ca;

        // 映射回原图坐标（det 输入按比例缩放过）
        var bcx = (dcx + 0.5) / sx - 0.5;
        var bcy = (dcy + 0.5) / sy - 0.5;
        var bwd = rw / sx, bht = rh / sy;
        if (bwd < 6 || bht < 6) continue;

        boxes.push({
          cx: bcx, cy: bcy, w: bwd, h: bht, angle: theta,
          score: probSum / count,
          // 供调试查看的轴对齐外接框
          x0: Math.max(0, Math.floor(bcx - bwd / 2)),
          y0: Math.max(0, Math.floor(bcy - bht / 2)),
          x1: Math.min(srcW, Math.ceil(bcx + bwd / 2)),
          y1: Math.min(srcH, Math.ceil(bcy + bht / 2))
        });
      }
    }

    // 阅读顺序：先按行（纵向重叠的合并成一排），再按左边界
    boxes.sort(function (a, b) {
      if (Math.abs(a.cy - b.cy) > Math.min(a.h, b.h) * 0.6) return a.cy - b.cy;
      return a.cx - b.cx;
    });
    return boxes;
  }

  async function runDet(ctx, rgba, W, H) {
    var size = detResize(W, H);
    var resized = resizeRGBA(rgba, W, H, size.w, size.h);
    var chw = toCHW(resized, size.w, size.h, DET_MEAN, DET_STD, cfg.detBgr);
    var input = new ctx.ort.Tensor('float32', chw, [1, 3, size.h, size.w]);
    var feeds = {};
    feeds[ctx.detInput] = input;
    var out = await ctx.detSession.run(feeds);
    var tensor = out[ctx.detOutput];
    // 输入边长被取整到 32 的倍数，还原坐标要用真实比例而非预设 scale
    return probToBoxes(tensor.data, size.w, size.h, size.w / W, size.h / H, W, H);
  }

  function tileRange(total, tile, overlap) {
    var list = [];
    var start = 0;
    while (true) {
      var end = Math.min(total, start + tile);
      list.push([start, end]);
      if (end >= total) break;
      start = Math.max(0, end - overlap);
    }
    return list;
  }

  function sortBoxes(boxes) {
    boxes.sort(function (a, b) {
      if (Math.abs(a.cy - b.cy) > Math.min(a.h, b.h) * 0.6) return a.cy - b.cy;
      return a.cx - b.cx;
    });
    return boxes;
  }

  /**
   * 大图分块检测：整图直接缩到 detMaxSide 会把小字压糊，导致漏检/错字。
   * 切成 ≤ detTile 的块，每块保持原分辨率检测；每块只保留“核心区”（去掉与相邻块重叠的边缘）
   * 内中心的框，保证同一行不会被两块重复输出，也不会被块边界切断两次。
   */
  async function runDetTiled(ctx, rgba, W, H) {
    var tile = cfg.detTile;
    if (Math.max(W, H) <= tile) return runDet(ctx, rgba, W, H);

    var ov = Math.max(32, Math.round(tile * 0.12));
    var xs = tileRange(W, tile, ov);
    var ys = tileRange(H, tile, ov);
    while (xs.length * ys.length > cfg.maxDetTiles) {
      tile = Math.round(tile * 1.35);
      xs = tileRange(W, tile, Math.round(tile * 0.12));
      ys = tileRange(H, tile, Math.round(tile * 0.12));
    }

    var boxes = [];
    for (var iy = 0; iy < ys.length; iy++) {
      for (var ix = 0; ix < xs.length; ix++) {
        var x0 = xs[ix][0], x1 = xs[ix][1], y0 = ys[iy][0], y1 = ys[iy][1];
        var tw = x1 - x0, th = y1 - y0;
        var sub = new Uint8ClampedArray(tw * th * 4);
        for (var y = 0; y < th; y++) {
          var srcOff = ((y0 + y) * W + x0) * 4;
          sub.set(rgba.subarray(srcOff, srcOff + tw * 4), y * tw * 4);
        }
        var coreL = ix > 0 ? (xs[ix - 1][1] + x0) / 2 : 0;
        var coreR = ix < xs.length - 1 ? (x1 + xs[ix + 1][0]) / 2 : W;
        var coreT = iy > 0 ? (ys[iy - 1][1] + y0) / 2 : 0;
        var coreB = iy < ys.length - 1 ? (y1 + ys[iy + 1][0]) / 2 : H;
        var local = await runDet(ctx, sub, tw, th);
        for (var k = 0; k < local.length; k++) {
          var b = local[k];
          var gcx = b.cx + x0, gcy = b.cy + y0;
          if (gcx < coreL || gcx >= coreR || gcy < coreT || gcy >= coreB) continue;
          boxes.push({
            cx: gcx, cy: gcy, w: b.w, h: b.h, angle: b.angle, score: b.score,
            x0: Math.max(0, Math.floor(gcx - b.w / 2)),
            y0: Math.max(0, Math.floor(gcy - b.h / 2)),
            x1: Math.min(W, Math.ceil(gcx + b.w / 2)),
            y1: Math.min(H, Math.ceil(gcy + b.h / 2))
          });
        }
      }
    }
    return sortBoxes(boxes);
  }

  // ------------------------------------------------------------------ 文字识别

  /** CTC 贪心解码：去空白、去相邻重复 */
  function decodeCTC(data, T, C, dict) {
    var text = '';
    var scoreSum = 0, scoreN = 0;
    var prev = 0;
    for (var t = 0; t < T; t++) {
      var base = t * C;
      var best = -1, bestIdx = 0;
      for (var c = 0; c < C; c++) {
        var v = data[base + c];
        if (v > best) { best = v; bestIdx = c; }
      }
      if (bestIdx !== 0 && bestIdx !== prev) {
        var di = bestIdx - 1;
        if (di < dict.length) text += dict[di];
        else if (di === dict.length) text += ' ';
        scoreSum += best > 0 ? best : 0;
        scoreN++;
      }
      prev = bestIdx;
    }
    return { text: text, score: scoreN ? scoreSum / scoreN : 0, chars: scoreN };
  }

  async function runRecBox(ctx, rgba, W, H, box) {
    var cw = box.w, ch = box.h;
    if (cw < 2 || ch < 2) return { text: '', score: 0 };

    // 识别模型支持动态宽度：整行一次送入（分段会在段边界重复/漏字）。
    // 极长的行按宽度上限等比缩小，避免张量过大拖慢推理。
    var th = cfg.recHeight;
    var tw = Math.max(cfg.recMinW, Math.round((cw * cfg.recHeight) / ch));
    if (tw > cfg.recMaxW) tw = cfg.recMaxW;

    // 按检测到的方向把文字拉正后缩放到 tw×48
    var resized = sampleRect(rgba, W, H, box.cx, box.cy, cw, ch, box.angle || 0, tw, th);
    var chw = toCHW(resized, tw, th,
      [cfg.recMean, cfg.recMean, cfg.recMean],
      [cfg.recStd, cfg.recStd, cfg.recStd], cfg.recBgr);
    var input = new ctx.ort.Tensor('float32', chw, [1, 3, th, tw]);
    var feeds = {};
    feeds[ctx.recInput] = input;
    var out = await ctx.recSession.run(feeds);
    var tensor = out[ctx.recOutput];
    return decodeCTC(tensor.data, tensor.dims[1], tensor.dims[2], ctx.dict);
  }

  // ------------------------------------------------------------------ 对外入口

  /**
   * @param {object} ort onnxruntime-web 命名空间
   * @param {object} opts { detUrl, recUrl, dictUrl, cfg }
   */
  async function create(ort, opts) {
    if (opts && opts.cfg) {
      Object.keys(opts.cfg).forEach(function (k) { cfg[k] = opts.cfg[k]; });
    }
    var sessOpts = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
    var detSession = await ort.InferenceSession.create(opts.detUrl, sessOpts);
    var recSession = await ort.InferenceSession.create(opts.recUrl, sessOpts);
    var dictText = await (await fetch(opts.dictUrl)).text();
    var dict = dictText.split('\n');
    if (dict.length && dict[dict.length - 1] === '') dict.pop();

    var ctx = {
      ort: ort,
      detSession: detSession,
      recSession: recSession,
      detInput: detSession.inputNames[0],
      detOutput: detSession.outputNames[0],
      recInput: recSession.inputNames[0],
      recOutput: recSession.outputNames[0],
      dict: dict
    };

    return {
      dictionarySize: dict.length,
      // 调试 / 测试用：单独跑检测或识别
      _detect: function (rgba, width, height) { return runDet(ctx, rgba, width, height); },
      _recognizeBox: function (rgba, width, height, box) { return runRecBox(ctx, rgba, width, height, box); },
      /**
       * @param {Uint8ClampedArray} rgba 整张图的 RGBA 像素
       * @param {number} width
       * @param {number} height
       * @param {function=} onProgress 进度回调（0~1）
       * @returns {Promise<{text:string, lines:Array}>}
       */
      recognize: async function (rgba, width, height, onProgress) {
        var boxes = await runDetTiled(ctx, rgba, width, height);
        var lines = [];
        for (var i = 0; i < boxes.length; i++) {
          var r = await runRecBox(ctx, rgba, width, height, boxes[i]);
          if (r.text && r.text.trim()) {
            lines.push({ text: r.text, score: r.score, box: boxes[i] });
          }
          if (onProgress) onProgress((i + 1) / Math.max(1, boxes.length));
        }
        var text = lines.map(function (l) { return l.text; }).join('\n');
        return { text: text, lines: lines };
      }
    };
  }

  global.PaddleOCRCore = {
    create: create,
    cfg: cfg,
    _internals: { resizeRGBA: resizeRGBA, sampleRect: sampleRect, decodeCTC: decodeCTC, probToBoxes: probToBoxes, tileRange: tileRange }
  };
})(typeof self !== 'undefined' ? self : this);
