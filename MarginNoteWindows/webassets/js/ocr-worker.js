/*!
 * PaddleOCR Web Worker
 * 在后台线程加载 onnxruntime-web + PP-OCRv4 模型，主线程只负责传像素与接收文本。
 */
(function () {
  'use strict';

  var LIB_BASE = new URL('../libs/paddleocr/', self.location.href).href;

  // onnxruntime-web（UMD 版，在 worker 中会挂到 self.ort）
  importScripts(LIB_BASE + 'ort.min.js');
  importScripts(new URL('./ocr-core.js', self.location.href).href);

  var ort = self.ort;
  // 只用本地 wasm，禁止任何联网行为；单线程即可，避免依赖跨源隔离
  ort.env.wasm.wasmPaths = LIB_BASE;
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.simd = true;

  var enginePromise = null;

  function getEngine() {
    if (!enginePromise) {
      enginePromise = PaddleOCRCore.create(ort, {
        detUrl: LIB_BASE + 'models/det.onnx',
        recUrl: LIB_BASE + 'models/rec.onnx',
        dictUrl: LIB_BASE + 'models/ppocr_keys_v1.txt'
      }).catch(function (err) {
        enginePromise = null;
        throw err;
      });
    }
    return enginePromise;
  }

  self.onmessage = async function (ev) {
    var msg = ev.data || {};
    var id = msg.id;

    if (msg.type === 'init') {
      try {
        await getEngine();
        self.postMessage({ id: id, type: 'ready', ok: true });
      } catch (err) {
        self.postMessage({ id: id, type: 'ready', ok: false, error: String((err && err.message) || err) });
      }
      return;
    }

    if (msg.type === 'recognize') {
      var t0 = Date.now();
      try {
        var engine = await getEngine();
        var rgba = new Uint8ClampedArray(msg.buffer);
        var res = await engine.recognize(rgba, msg.width, msg.height, function (p) {
          self.postMessage({ id: id, type: 'progress', ok: true, progress: p });
        });
        self.postMessage({
          id: id, type: 'result', ok: true,
          text: res.text, lines: res.lines, ms: Date.now() - t0
        });
      } catch (err) {
        self.postMessage({ id: id, type: 'result', ok: false, error: String((err && err.message) || err) });
      }
      return;
    }

    self.postMessage({ id: id, type: 'result', ok: false, error: 'unknown message type: ' + msg.type });
  };
})();
