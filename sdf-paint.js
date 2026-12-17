/* SDF Paint: холст, инструменты, живой SDF, цветной вид и сохранение в PNG.
 * Само поле расстояний считает sdf-worker.js в отдельном потоке.
 * Обычный скрипт, без модулей и сборки. */
(function () {
  'use strict';

  const N = 1024;            // рабочая маска N×N
  const DRAFT_N = 256;       // уменьшенная маска для черновика во время мазка
  const UNDO_LIMIT = 30;
  const SPREAD_DELAY = 100;  // мс после движения ползунка spread
  const SHAPE_TOOLS = new Set(['line', 'rect', 'ellipse']);

  const root = document.getElementById('sdf-paint');
  if (!root) return;
  const $ = (name) => root.querySelector(`[data-sdfp="${name}"]`);
  const $$ = (name) => root.querySelectorAll(`[data-sdfp="${name}"]`);

  const ui = {
    tools: $$('tool'), shapeModes: $$('shape-mode'),
    brushRange: $('brush-range'), brushNumber: $('brush-number'),
    undo: $('undo'), redo: $('redo'), clear: $('clear'), invert: $('invert'),
    load: $('load'), file: $('file'),
    importPanel: $('import'), importSources: $$('import-source'),
    thresholdRange: $('threshold-range'), thresholdNumber: $('threshold-number'),
    importDone: $('import-done'), importCancel: $('import-cancel'),
    draw: $('draw'), drawFrame: $('draw-frame'),
    result: $('result'), resultFrame: $('result-frame'), empty: $('empty'), badge: $('badge'),
    viewModes: $$('view-mode'), readout: $('readout'),
    size: $('size'), spreadRange: $('spread-range'), spreadNumber: $('spread-number'),
    colors: $('colors'),
    fillColor: $('fill-color'), outlineColor: $('outline-color'), glowColor: $('glow-color'),
    outlineRange: $('outline-range'), outlineNumber: $('outline-number'),
    glowRange: $('glow-range'), glowNumber: $('glow-number'),
    bgColor: $('bg-color'), bgTransparent: $('bg-transparent'),
    saveSdf: $('save-sdf'), saveMask: $('save-mask'), savePreview: $('save-preview'),
    previewNote: $('preview-note'), status: $('status'),
    edgeWarning: $('edge-warning'), noiseWarning: $('noise-warning'),
  };

  const state = {
    tool: 'brush',
    shapeMode: 'fill',   // фигуры заливают белым или вырезают чёрным
    brush: Number(ui.brushRange.value),
    size: Number(ui.size.value),
    spread: Number(ui.spreadRange.value),
    view: 'sdf',         // 'sdf' или 'color'
    outline: Number(ui.outlineRange.value),
    glow: Number(ui.glowRange.value),
  };

  const READOUT_HINT = ui.readout.textContent;
  const EMPTY_TEXT = ui.empty.textContent;

  // ---------------------------------------------------------------- маска
  // Рабочая маска живёт вне страницы: непрозрачный фон, только чёрный и белый
  // (плюс сглаженные края кисти). Видимый холст только показывает её.

  const mask = document.createElement('canvas');
  mask.width = mask.height = N;
  const mctx = mask.getContext('2d', { willReadFrequently: true });
  let maskVersion = 0;

  mctx.fillStyle = '#000';
  mctx.fillRect(0, 0, N, N);
  mctx.fillStyle = '#fff';
  mctx.beginPath();
  mctx.arc(N / 2, N / 2, 300, 0, Math.PI * 2);
  mctx.fill();

  // Маска хранит серый (R = G = B), поэтому достаточно одного канала.
  function readChannel() {
    const d = mctx.getImageData(0, 0, N, N).data;
    const out = new Uint8Array(N * N);
    for (let i = 0; i < out.length; i++) out[i] = d[i * 4];
    return out;
  }

  function writeChannel(ch) {
    mctx.putImageData(grayImageData(ch, N), 0, 0);
  }

  function grayImageData(bytes, size) {
    const img = new ImageData(size, size), d = img.data;
    for (let i = 0, j = 0; i < bytes.length; i++, j += 4) {
      d[j] = d[j + 1] = d[j + 2] = bytes[i];
      d[j + 3] = 255;
    }
    return img;
  }

  function threshold(rgba, len) {
    const out = new Uint8Array(len);
    for (let i = 0; i < len; i++) out[i] = rgba[i * 4] > 127 ? 255 : 0;
    return out;
  }

  // Маска 1024×1024 после порога: её считают и её же сохраняют в PNG.
  function fullMask() {
    return threshold(mctx.getImageData(0, 0, N, N).data, N * N);
  }

  const draft = document.createElement('canvas');
  draft.width = draft.height = DRAFT_N;
  const dctx = draft.getContext('2d', { willReadFrequently: true });

  function draftMask() {
    dctx.imageSmoothingEnabled = true;
    dctx.imageSmoothingQuality = 'high';
    dctx.drawImage(mask, 0, 0, DRAFT_N, DRAFT_N);
    return threshold(dctx.getImageData(0, 0, DRAFT_N, DRAFT_N).data, DRAFT_N * DRAFT_N);
  }

  function maskChanged() {
    maskVersion++;
    scheduleView();
  }

  // Пока идёт мазок, черновик фигуры или импорт, другие правки ждут.
  function editing() {
    return !!(stroke || shape || importing);
  }

  // ---------------------------------------------------------------- отмена

  const undoStack = [];
  let redoStack = [];

  function pushUndo() {
    undoStack.push(readChannel());
    if (undoStack.length > UNDO_LIMIT) undoStack.shift();
    redoStack = [];
    updateHistoryButtons();
  }

  function undo() {
    if (editing() || !undoStack.length) return;
    redoStack.push(readChannel());
    writeChannel(undoStack.pop());
    afterEdit();
  }

  function redo() {
    if (editing() || !redoStack.length) return;
    undoStack.push(readChannel());
    writeChannel(redoStack.pop());
    afterEdit();
  }

  function updateHistoryButtons() {
    const busy = !!importing;
    ui.undo.disabled = busy || !undoStack.length;
    ui.redo.disabled = busy || !redoStack.length;
    ui.clear.disabled = ui.invert.disabled = ui.load.disabled = busy;
  }

  function afterEdit() {
    maskChanged();
    updateHistoryButtons();
    requestCompute(false);
  }

  function clearMask() {
    if (editing()) return;
    pushUndo();
    mctx.fillStyle = '#000';
    mctx.fillRect(0, 0, N, N);
    afterEdit();
  }

  function invertMask() {
    if (editing()) return;
    pushUndo();
    const ch = readChannel();
    for (let i = 0; i < ch.length; i++) ch[i] = 255 - ch[i];
    writeChannel(ch);
    afterEdit();
  }

  // ---------------------------------------------------------------- кисть и ластик

  const view = ui.draw;
  const vctx = view.getContext('2d');
  let stroke = null;  // { id, last, redoBackup } пока палец или кнопка мыши нажаты
  let shape = null;   // { id, tool, start, end, shift } черновик линии или фигуры
  let hover = null;   // курсор в координатах маски, для контура кисти

  function toMask(e, rect) {
    return {
      x: (e.clientX - rect.left) * N / rect.width,
      y: (e.clientY - rect.top) * N / rect.height,
    };
  }

  // Нечётная кисть ставится в центр пикселя, чётная в угол: так края ровнее.
  function snap(p) {
    const f = state.brush % 2 ? (v) => Math.floor(v) + 0.5 : Math.round;
    return { x: f(p.x), y: f(p.y) };
  }

  function paintSegment(ctx, a, b, color) {
    ctx.fillStyle = ctx.strokeStyle = color;
    ctx.beginPath();
    if (a.x === b.x && a.y === b.y) {
      ctx.arc(a.x, a.y, state.brush / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.lineWidth = state.brush;
      ctx.lineCap = 'round';
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
  }

  // ---------------------------------------------------------------- линия и фигуры

  // Геометрия черновика; Shift даёт шаг 45° у линии, квадрат и круг у фигур.
  function shapeGeometry(s) {
    if (s.tool === 'line') {
      const a = snap(s.start);
      let b = snap(s.end);
      if (s.shift) {
        const dx = s.end.x - s.start.x, dy = s.end.y - s.start.y;
        const step = Math.PI / 4;
        const angle = Math.round(Math.atan2(dy, dx) / step) * step;
        const len = Math.hypot(dx, dy);
        b = snap({ x: s.start.x + Math.cos(angle) * len, y: s.start.y + Math.sin(angle) * len });
      }
      return { a, b };
    }
    const x0 = Math.round(s.start.x), y0 = Math.round(s.start.y);
    let w = Math.round(s.end.x) - x0, h = Math.round(s.end.y) - y0;
    if (s.shift) {
      const side = Math.max(Math.abs(w), Math.abs(h));
      w = (w < 0 ? -1 : 1) * side;
      h = (h < 0 ? -1 : 1) * side;
    }
    return { x: Math.min(x0, x0 + w), y: Math.min(y0, y0 + h), w: Math.abs(w), h: Math.abs(h) };
  }

  function shapeIsEmpty(s, g) {
    return s.tool !== 'line' && (g.w < 1 || g.h < 1);
  }

  function paintShape(ctx, s, g, color) {
    if (s.tool === 'line') return paintSegment(ctx, g.a, g.b, color);
    ctx.fillStyle = color;
    ctx.beginPath();
    if (s.tool === 'rect') ctx.rect(g.x, g.y, g.w, g.h);
    else ctx.ellipse(g.x + g.w / 2, g.y + g.h / 2, g.w / 2, g.h / 2, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  function shapeColor() {
    return state.shapeMode === 'cut' ? '#000' : '#fff';
  }

  function commitShape() {
    const s = shape;
    shape = null;
    const g = shapeGeometry(s);
    if (shapeIsEmpty(s, g)) {
      scheduleView();
      return;
    }
    pushUndo();
    paintShape(mctx, s, g, shapeColor());
    afterEdit();
  }

  // ---------------------------------------------------------------- указатель

  view.addEventListener('pointerdown', (e) => {
    if (editing() || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    view.setPointerCapture(e.pointerId);
    const rect = view.getBoundingClientRect();
    const p = toMask(e, rect);
    hover = p;
    if (SHAPE_TOOLS.has(state.tool)) {
      shape = { id: e.pointerId, tool: state.tool, start: p, end: p, shift: e.shiftKey };
      scheduleView();
      return;
    }
    const redoBackup = redoStack;
    pushUndo();
    const s = snap(p);
    stroke = { id: e.pointerId, last: s, redoBackup };
    paintSegment(mctx, s, s, strokeColor());
    maskChanged();
    scheduleDraft();
  });

  function strokeColor() {
    return state.tool === 'eraser' ? '#000' : '#fff';
  }

  view.addEventListener('pointermove', (e) => {
    const rect = view.getBoundingClientRect();
    trackPointer(view, e);
    if (stroke && e.pointerId === stroke.id) {
      const list = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
      for (const ev of list.length ? list : [e]) {
        const p = snap(toMask(ev, rect));
        paintSegment(mctx, stroke.last, p, strokeColor());
        stroke.last = p;
      }
      hover = toMask(e, rect);
      maskChanged();
      scheduleDraft();
    } else if (shape && e.pointerId === shape.id) {
      shape.end = hover = toMask(e, rect);
      shape.shift = e.shiftKey;
      scheduleView();
    } else if (!stroke && !shape) {
      hover = toMask(e, rect);
      scheduleView();
    }
  });

  function endPointer(e, cancelled) {
    if (shape && e.pointerId === shape.id) {
      if (cancelled) {
        shape = null;
        scheduleView();
      } else {
        commitShape();
      }
    } else if (stroke && e.pointerId === stroke.id) {
      if (cancelled) {
        // Браузер забрал жест себе: мазок убираем целиком, историю повтора возвращаем.
        writeChannel(undoStack.pop());
        redoStack = stroke.redoBackup;
      }
      stroke = null;
      afterEdit();
    } else {
      return;
    }
    if (e.pointerType !== 'mouse') hover = null;
  }

  view.addEventListener('pointerup', (e) => endPointer(e, false));
  view.addEventListener('lostpointercapture', (e) => endPointer(e, false));
  view.addEventListener('pointercancel', (e) => endPointer(e, true));
  view.addEventListener('pointerleave', () => {
    if (stroke || shape) return;
    hover = null;
    scheduleView();
    clearReadout();
  });
  view.addEventListener('contextmenu', (e) => e.preventDefault());

  let viewQueued = false;
  function scheduleView() {
    if (viewQueued) return;
    viewQueued = true;
    requestAnimationFrame(renderView);
  }

  // Видимый холст: маска плюс подсказки. В саму маску подсказки не попадают.
  function renderView() {
    viewQueued = false;
    vctx.drawImage(mask, 0, 0);
    const width = view.getBoundingClientRect().width;
    if (!width) return;
    const px = N / width;  // сколько пикселей маски в одном пикселе экрана

    if (shape) {
      const g = shapeGeometry(shape);
      vctx.save();
      vctx.globalAlpha = 0.85;
      paintShape(vctx, shape, g, shapeColor());
      vctx.restore();
      // Пунктир, чтобы черновик было видно и при вырезании по чёрному.
      vctx.save();
      vctx.setLineDash([6 * px, 4 * px]);
      vctx.lineWidth = 1.5 * px;
      vctx.strokeStyle = '#e38209';
      vctx.beginPath();
      if (shape.tool === 'line') {
        vctx.moveTo(g.a.x, g.a.y);
        vctx.lineTo(g.b.x, g.b.y);
      } else if (shape.tool === 'rect') {
        vctx.rect(g.x, g.y, g.w, g.h);
      } else if (g.w > 0 && g.h > 0) {
        vctx.ellipse(g.x + g.w / 2, g.y + g.h / 2, g.w / 2, g.h / 2, 0, 0, Math.PI * 2);
      }
      vctx.stroke();
      vctx.restore();
      return;
    }

    // Контур кисти: у кисти, ластика и линии. Тёмная и светлая линия видны на любом фоне.
    if (!hover || state.tool === 'rect' || state.tool === 'ellipse') return;
    const r = Math.max(state.brush / 2, px);
    vctx.beginPath();
    vctx.arc(hover.x, hover.y, r, 0, Math.PI * 2);
    vctx.lineWidth = 3 * px;
    vctx.strokeStyle = 'rgba(0, 0, 0, .7)';
    vctx.stroke();
    vctx.lineWidth = 1.5 * px;
    vctx.strokeStyle = state.tool === 'eraser' ? '#e38209' : '#fff';
    vctx.stroke();
  }

  window.addEventListener('resize', scheduleView);

  // ---------------------------------------------------------------- импорт картинки

  let importing = null;  // { pixels, redoBackup } пока открыта панель импорта

  async function startImport(file) {
    if (!file || editing()) return;
    let bitmap;
    try {
      bitmap = await createImageBitmap(file);
    } catch (err) {
      console.error(err);
      setStatus('Could not open the picture. Use PNG, JPG or WebP.', 'error');
      return;
    }
    // Вписываем в холст целиком, по центру.
    const k = Math.min(N / bitmap.width, N / bitmap.height);
    const w = Math.max(1, Math.round(bitmap.width * k)), h = Math.max(1, Math.round(bitmap.height * k));
    const x = Math.floor((N - w) / 2), y = Math.floor((N - h) / 2);
    const c = document.createElement('canvas');
    c.width = c.height = N;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, x, y, w, h);
    bitmap.close();
    if (editing()) return;  // пока файл читался, начали рисовать
    const pixels = ctx.getImageData(0, 0, N, N).data;

    // Есть прозрачность внутри самой картинки — маска по ней, иначе по яркости.
    let hasAlpha = false;
    for (let yy = y + 1; yy < y + h - 1 && !hasAlpha; yy++) {
      for (let xx = x + 1; xx < x + w - 1; xx++) {
        if (pixels[(yy * N + xx) * 4 + 3] < 250) { hasAlpha = true; break; }
      }
    }
    for (const r of ui.importSources) r.checked = r.value === (hasAlpha ? 'alpha' : 'luma');

    const redoBackup = redoStack;
    pushUndo();
    importing = { pixels, redoBackup };
    ui.importPanel.hidden = false;
    updateHistoryButtons();
    applyImport();
    setStatus(`Loaded: ${file.name}`);
  }

  function importSource() {
    for (const r of ui.importSources) if (r.checked) return r.value;
    return 'luma';
  }

  function applyImport() {
    if (!importing) return;
    const src = importing.pixels, t = Number(ui.thresholdRange.value);
    const byAlpha = importSource() === 'alpha';
    const ch = new Uint8Array(N * N);
    for (let i = 0, j = 0; i < ch.length; i++, j += 4) {
      // Прозрачное считаем лежащим на чёрном: вне картинки фигуры нет.
      const v = byAlpha
        ? src[j + 3]
        : (0.2126 * src[j] + 0.7152 * src[j + 1] + 0.0722 * src[j + 2]) * src[j + 3] / 255;
      ch[i] = v >= t ? 255 : 0;
    }
    writeChannel(ch);
    maskChanged();
    requestCompute(false);
  }

  function finishImport(keep) {
    if (!importing) return;
    if (!keep) {
      writeChannel(undoStack.pop());
      redoStack = importing.redoBackup;
      setStatus('');
    }
    importing = null;
    ui.importPanel.hidden = true;
    afterEdit();
    ui.load.focus();
  }

  ui.load.addEventListener('click', () => ui.file.click());
  ui.file.addEventListener('change', () => {
    const file = ui.file.files[0];
    ui.file.value = '';  // тот же файл можно выбрать ещё раз
    startImport(file);
  });
  for (const r of ui.importSources) r.addEventListener('change', applyImport);
  ui.importDone.addEventListener('click', () => finishImport(true));
  ui.importCancel.addEventListener('click', () => finishImport(false));

  ui.drawFrame.addEventListener('dragover', (e) => {
    if (!e.dataTransfer || ![...e.dataTransfer.types].includes('Files')) return;
    e.preventDefault();
    ui.drawFrame.classList.add('sdfp-frame-dragover');
  });
  ui.drawFrame.addEventListener('dragleave', () => ui.drawFrame.classList.remove('sdfp-frame-dragover'));
  ui.drawFrame.addEventListener('drop', (e) => {
    e.preventDefault();
    ui.drawFrame.classList.remove('sdfp-frame-dragover');
    const file = e.dataTransfer.files[0];
    if (file && /^image\/(png|jpeg|webp)$/.test(file.type)) startImport(file);
    else setStatus('Use PNG, JPG or WebP.', 'error');
  });

  // ---------------------------------------------------------------- расчёт
  // В работе не больше одного запроса; пока он считается, помним только
  // последний следующий. Маску снимаем в момент отправки, поэтому она свежая.

  let worker = null;
  let lastId = 0;
  let shownId = 0;
  let inflight = null;  // что считается сейчас
  let pending = null;   // что посчитать следом
  let shown = null;     // последний показанный результат
  let lastFull = null;  // последний полный (не черновой) результат
  let waiters = [];     // сохранения, которые ждут полного расчёта
  let spreadTimer = 0;

  try {
    worker = new Worker(root.dataset.workerUrl);
    worker.onmessage = onResult;
    worker.onerror = onWorkerError;
  } catch (err) {
    console.error(err);
    worker = null;
  }

  function requestCompute(isDraft) {
    pending = { draft: isDraft };
    pump();
  }

  function pump() {
    if (!worker || inflight || !pending) return;
    const isDraft = pending.draft;
    pending = null;
    const n = isDraft ? DRAFT_N : N;
    const size = isDraft ? Math.min(DRAFT_N, state.size) : state.size;
    const data = isDraft ? draftMask() : fullMask();
    inflight = {
      id: ++lastId,
      draft: isDraft,
      maskVersion,
      size,
      targetSize: state.size,
      spread: state.spread,
    };
    // Spread задаётся в пикселях итогового размера, черновик меньше.
    const spread = state.spread * size / state.size;
    worker.postMessage({ id: inflight.id, mask: data, n, size, spread }, [data.buffer]);
    updateBadge();
  }

  function onResult(e) {
    const meta = inflight;
    const data = e.data;
    inflight = null;
    if (meta && data.id === meta.id && data.id > shownId) {
      shownId = data.id;
      const res = Object.assign({}, meta, {
        empty: !!data.empty, dist: data.dist || null, bytes: data.bytes || null,
      });
      shown = res;
      if (!res.draft) lastFull = res;
      renderResult(res);
    }
    pump();
    settleWaiters();
    updateBadge();
  }

  function onWorkerError(e) {
    console.error('sdf-worker:', e.message || e);
    e.preventDefault();
    worker = null;
    inflight = pending = null;
    setStatus('Could not compute the SDF. Reload the page.', 'error');
    for (const w of waiters) w.reject(new Error('SDF computation is not working'));
    waiters = [];
    updateBadge();
  }

  function sameState(r) {
    return r.maskVersion === maskVersion && r.size === state.size && r.spread === state.spread;
  }

  function fullIsCurrent() {
    return !!lastFull && sameState(lastFull);
  }

  // Полный результат для текущей маски и настроек. Черновик для этого не годится.
  function waitForFull() {
    return new Promise((resolve, reject) => {
      if (!worker) return reject(new Error('SDF computation is not working. Reload the page.'));
      if (fullIsCurrent()) return resolve(lastFull);
      waiters.push({ resolve, reject });
      clearTimeout(spreadTimer);
      if (!(inflight && !inflight.draft && sameState(inflight))) requestCompute(false);
    });
  }

  function settleWaiters() {
    if (!waiters.length) return;
    if (fullIsCurrent()) {
      for (const w of waiters) w.resolve(lastFull);
      waiters = [];
    } else if (!inflight && !pending && !stroke) {
      requestCompute(false);  // пока считали, что-то поменялось
    }
  }

  let draftQueued = false;
  function scheduleDraft() {
    if (draftQueued) return;
    draftQueued = true;
    requestAnimationFrame(() => {
      draftQueued = false;
      if (stroke) requestCompute(true);
    });
  }

  // ---------------------------------------------------------------- цветной вид

  function hexToRgb(hex) {
    const v = parseInt(hex.slice(1), 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  }

  const cover = (x) => (x <= -0.5 ? 0 : x >= 0.5 ? 1 : x + 0.5);  // край в 1 пиксель

  // Обычное наложение «поверх» без предумножения: px = [r, g, b, a].
  function over(px, c, alpha) {
    if (alpha <= 0) return;
    const keep = px[3] * (1 - alpha), na = alpha + keep;
    px[0] = (c[0] * alpha + px[0] * keep) / na;
    px[1] = (c[1] * alpha + px[1] * keep) / na;
    px[2] = (c[2] * alpha + px[2] * keep) / na;
    px[3] = na;
  }

  // Цвет по полю расстояний. Слои снизу вверх: фон, свечение, обводка, заливка.
  // Толщина и радиус заданы в пикселях итогового размера, черновик меньше.
  function previewImageData(res) {
    const { size, dist } = res;
    const k = size / res.targetSize;
    const w = state.outline * k, g = state.glow * k;
    const fill = hexToRgb(ui.fillColor.value);
    const line = hexToRgb(ui.outlineColor.value);
    const glow = hexToRgb(ui.glowColor.value);
    const bg = hexToRgb(ui.bgColor.value);
    const bgA = ui.bgTransparent.checked ? 0 : 1;
    const img = new ImageData(size, size), out = img.data;
    const px = new Float64Array(4);
    for (let i = 0, j = 0; i < dist.length; i++, j += 4) {
      const d = dist[i];
      px[0] = bg[0]; px[1] = bg[1]; px[2] = bg[2]; px[3] = bgA;
      if (g > 0) {
        const t = Math.min(1, Math.max(0, 1 + (d + w) / g));
        over(px, glow, t * t);
      }
      // Обводка лежит под заливкой, поэтому её слой доходит до самого центра:
      // так между обводкой и заливкой не просвечивает фон.
      if (w > 0) over(px, line, cover(d + w));
      over(px, fill, cover(d));
      out[j] = px[0]; out[j + 1] = px[1]; out[j + 2] = px[2]; out[j + 3] = Math.round(px[3] * 255);
    }
    return img;
  }

  // Обводка и свечение вместе не дальше spread: дальше в SDF нет данных.
  function updateEffectLimits() {
    const outline = Math.min(state.outline, state.spread);
    const glowMax = state.spread - outline;
    const glow = Math.min(state.glow, glowMax);
    ui.outlineRange.max = ui.outlineNumber.max = state.spread;
    ui.glowRange.max = ui.glowNumber.max = glowMax;
    if (outline !== state.outline) ui.outlineRange.value = ui.outlineNumber.value = state.outline = outline;
    if (glow !== state.glow) ui.glowRange.value = ui.glowNumber.value = state.glow = glow;
    // Ползунок мог встать не туда, пока max был меньше значения.
    ui.outlineRange.value = state.outline;
    ui.glowRange.value = state.glow;
  }

  let previewQueued = false;
  function schedulePreview() {
    if (previewQueued || state.view !== 'color') return;
    previewQueued = true;
    requestAnimationFrame(() => {
      previewQueued = false;
      if (shown) renderResult(shown);
    });
  }

  function setView(mode) {
    state.view = mode;
    for (const b of ui.viewModes) b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
    const color = mode === 'color';
    ui.colors.hidden = !color;
    ui.savePreview.hidden = ui.previewNote.hidden = !color;
    ui.result.setAttribute('aria-label', color ? 'The shape in color, made from the distance field' : 'Distance field');
    if (shown) renderResult(shown);
  }

  // ---------------------------------------------------------------- результат

  const rctx = ui.result.getContext('2d');

  function renderResult(res) {
    ui.empty.hidden = !res.empty;
    if (!res.draft) ui.edgeWarning.hidden = res.empty || !edgeClipped(res);
    if (res.empty) {
      refreshReadout();
      return;
    }
    const canvas = ui.result;
    const color = state.view === 'color';
    if (canvas.width !== res.size) canvas.width = canvas.height = res.size;
    rctx.putImageData(color ? previewImageData(res) : grayImageData(res.bytes, res.size), 0, 0);
    ui.resultFrame.classList.toggle('sdfp-checker', color && ui.bgTransparent.checked);
    // Мелкий результат показываем крупными пикселями, а не размытым. При малом
    // дробном увеличении крупные пиксели дают зазубрины, поэтому только от 2×.
    const shownPx = canvas.getBoundingClientRect().width * (window.devicePixelRatio || 1);
    canvas.classList.toggle('sdfp-pixelated', res.size * 2 <= shownPx);
    refreshReadout();
  }

  // Поле обрежется, если у границы холста расстояние до края меньше spread.
  function edgeClipped(res) {
    const { dist, size, spread } = res;
    const last = size - 1;
    for (let i = 0; i < size; i++) {
      if (Math.abs(dist[i]) < spread || Math.abs(dist[last * size + i]) < spread ||
          Math.abs(dist[i * size]) < spread || Math.abs(dist[i * size + last]) < spread) {
        return true;
      }
    }
    return false;
  }

  function updateBadge() {
    let text = '';
    if (!worker) text = 'not working';
    else if (inflight || pending) text = 'computing…';
    else if (shown && shown.draft) text = 'draft';
    else if (shown && !shown.empty) text = `${shown.size}×${shown.size}, spread ${shown.spread}`;
    ui.badge.textContent = text;
  }

  // ---------------------------------------------------------------- расстояние под курсором

  const numberFormat = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 1, maximumFractionDigits: 1,
  });
  let pointer = null;  // { canvas, clientX, clientY }

  function trackPointer(canvas, e) {
    pointer = { canvas, clientX: e.clientX, clientY: e.clientY };
    refreshReadout();
  }

  function clearReadout() {
    pointer = null;
    ui.readout.textContent = READOUT_HINT;
  }

  function refreshReadout() {
    if (!pointer) return;
    const res = shown;
    if (!res || res.empty) {
      ui.readout.textContent = res ? EMPTY_TEXT : READOUT_HINT;
      return;
    }
    const rect = pointer.canvas.getBoundingClientRect();
    const u = (pointer.clientX - rect.left) / rect.width;
    const v = (pointer.clientY - rect.top) / rect.height;
    if (!(u >= 0 && u < 1 && v >= 0 && v < 1)) return;
    const x = Math.floor(u * res.size), y = Math.floor(v * res.size);
    // Черновик меньше итогового размера: переводим в пиксели результата.
    const d = res.dist[y * res.size + x] * res.targetSize / res.size;
    const where = Math.abs(d) < 0.05 ? 'on the edge' : d > 0 ? 'inside' : 'outside';
    const sign = d > 0 ? '+' : d < 0 ? '−' : '';
    ui.readout.textContent =
      `Distance to the edge: ${sign}${numberFormat.format(Math.abs(d))} result px, ${where}`;
  }

  ui.result.addEventListener('pointermove', (e) => trackPointer(ui.result, e));
  ui.result.addEventListener('pointerleave', clearReadout);

  // ---------------------------------------------------------------- сохранение

  function setStatus(text, kind) {
    ui.status.textContent = text;
    ui.status.classList.toggle('sdfp-message-error', kind === 'error');
  }

  function downloadImage(img, name) {
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    canvas.getContext('2d').putImageData(img, 0, 0);
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (!blob) return reject(new Error('The browser could not create the PNG'));
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        // Сразу отзывать ссылку нельзя: некоторые браузеры ещё не начали загрузку.
        setTimeout(() => URL.revokeObjectURL(url), 10000);
        resolve();
      }, 'image/png');
    });
  }

  // Сохранение по полному расчёту: SDF или цветной вид того же размера.
  async function saveFromField(button, makeImage, makeName) {
    button.disabled = true;
    setStatus('Computing the SDF…');
    try {
      const res = await waitForFull();
      if (res.empty) {
        setStatus('Draw a shape: an empty canvas has no edge', 'error');
        return;
      }
      const name = makeName(res);
      await downloadImage(makeImage(res), name);
      setStatus(`Saved: ${name}`);
    } catch (err) {
      console.error(err);
      setStatus(err.message, 'error');
    } finally {
      button.disabled = false;
    }
  }

  function saveSdf() {
    return saveFromField(ui.saveSdf,
      (res) => grayImageData(res.bytes, res.size),
      (res) => `sdf_${res.size}_spread${res.spread}.png`);
  }

  function savePreview() {
    return saveFromField(ui.savePreview, previewImageData, (res) => `preview_${res.size}.png`);
  }

  async function saveMask() {
    try {
      const name = `mask_${N}.png`;
      await downloadImage(grayImageData(fullMask(), N), name);
      setStatus(`Saved: ${name}`);
    } catch (err) {
      console.error(err);
      setStatus(err.message, 'error');
    }
  }

  // Brave и Firefox в строгом режиме подмешивают шум в пиксели холста.
  function canvasIsNoisy() {
    const c = document.createElement('canvas');
    c.width = c.height = 16;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    const src = new ImageData(16, 16);
    for (let i = 0; i < 256; i++) {
      src.data[i * 4] = src.data[i * 4 + 1] = src.data[i * 4 + 2] = i;
      src.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(src, 0, 0);
    const back = ctx.getImageData(0, 0, 16, 16).data;
    for (let i = 0; i < back.length; i++) if (back[i] !== src.data[i]) return true;
    return false;
  }

  // ---------------------------------------------------------------- элементы управления

  function setTool(tool) {
    if (shape) return;
    state.tool = tool;
    for (const b of ui.tools) b.setAttribute('aria-pressed', String(b.dataset.tool === tool));
    scheduleView();
  }

  function setShapeMode(mode) {
    state.shapeMode = mode;
    for (const b of ui.shapeModes) b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
    scheduleView();
  }

  // Ползунок и поле с числом показывают одно значение.
  function bindNumber(range, number, onChange) {
    range.addEventListener('input', () => {
      number.value = range.value;
      onChange(Number(range.value));
    });
    number.addEventListener('change', () => {
      const min = Number(range.min), max = Number(range.max);
      let v = Math.round(Number(number.value));
      if (!Number.isFinite(v)) v = Number(range.value);
      v = Math.min(max, Math.max(min, v));
      number.value = range.value = v;
      onChange(v);
    });
  }

  function setBrush(v) {
    v = Math.min(200, Math.max(1, Math.round(v)));
    state.brush = v;
    ui.brushRange.value = ui.brushNumber.value = v;
    scheduleView();
  }

  for (const b of ui.tools) b.addEventListener('click', () => setTool(b.dataset.tool));
  for (const b of ui.shapeModes) b.addEventListener('click', () => setShapeMode(b.dataset.mode));
  for (const b of ui.viewModes) b.addEventListener('click', () => setView(b.dataset.mode));

  bindNumber(ui.brushRange, ui.brushNumber, setBrush);

  bindNumber(ui.spreadRange, ui.spreadNumber, (v) => {
    state.spread = v;
    updateEffectLimits();
    schedulePreview();
    clearTimeout(spreadTimer);
    spreadTimer = setTimeout(() => requestCompute(false), SPREAD_DELAY);
  });

  ui.size.addEventListener('change', () => {
    state.size = Number(ui.size.value);
    requestCompute(false);
  });

  bindNumber(ui.thresholdRange, ui.thresholdNumber, applyImport);

  bindNumber(ui.outlineRange, ui.outlineNumber, (v) => {
    state.outline = v;
    updateEffectLimits();
    schedulePreview();
  });
  bindNumber(ui.glowRange, ui.glowNumber, (v) => {
    state.glow = v;
    schedulePreview();
  });
  for (const el of [ui.fillColor, ui.outlineColor, ui.glowColor, ui.bgColor, ui.bgTransparent]) {
    el.addEventListener('input', schedulePreview);
    el.addEventListener('change', schedulePreview);
  }

  ui.undo.addEventListener('click', undo);
  ui.redo.addEventListener('click', redo);
  ui.clear.addEventListener('click', clearMask);
  ui.invert.addEventListener('click', invertMask);
  ui.saveSdf.addEventListener('click', saveSdf);
  ui.saveMask.addEventListener('click', saveMask);
  ui.savePreview.addEventListener('click', savePreview);

  // ---------------------------------------------------------------- клавиши
  // По event.code, чтобы работало и в русской раскладке. На Mac вместо Ctrl — Cmd.

  const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  const TOOL_KEYS = { KeyB: 'brush', KeyE: 'eraser', KeyL: 'line', KeyR: 'rect', KeyO: 'ellipse' };

  function typingInto(el) {
    if (!el) return false;
    if (el.isContentEditable || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
    if (el.tagName !== 'INPUT') return false;
    return !['range', 'checkbox', 'radio', 'button', 'color', 'file'].includes(el.type);
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Shift' && shape) {
      shape.shift = true;
      scheduleView();
    }
    if (e.defaultPrevented || e.altKey || typingInto(document.activeElement)) return;
    const mod = isMac ? e.metaKey : e.ctrlKey;
    const otherMod = isMac ? e.ctrlKey : e.metaKey;
    if (otherMod) return;

    if (mod) {
      if (e.code === 'KeyZ' && !e.shiftKey) undo();
      else if ((e.code === 'KeyZ' && e.shiftKey) || (e.code === 'KeyY' && !e.shiftKey)) redo();
      else return;
      e.preventDefault();
      return;
    }
    if (e.code === 'Escape') {
      if (shape) {
        shape = null;
        scheduleView();
      } else if (importing) {
        finishImport(false);
      } else {
        return;
      }
      e.preventDefault();
      return;
    }
    if (e.shiftKey) return;
    if (TOOL_KEYS[e.code]) {
      if (!e.repeat) setTool(TOOL_KEYS[e.code]);
    } else if (e.code === 'BracketLeft' || e.code === 'BracketRight') {
      const step = Math.max(1, Math.round(state.brush * 0.1));
      setBrush(state.brush + (e.code === 'BracketRight' ? step : -step));
    } else {
      return;
    }
    e.preventDefault();
  });

  document.addEventListener('keyup', (e) => {
    if (e.key === 'Shift' && shape) {
      shape.shift = false;
      scheduleView();
    }
  });

  // ---------------------------------------------------------------- старт

  if (!worker) setStatus('The browser could not start the SDF computation.', 'error');
  ui.noiseWarning.hidden = !canvasIsNoisy();
  updateEffectLimits();
  updateHistoryButtons();
  maskChanged();
  requestCompute(false);
  updateBadge();
})();
