import { PUZZLES, GRID_SIZE, parsePuzzle } from './puzzles.js';

/* ==========================================================================
   Colour Me Bad — game logic
   ========================================================================== */
const $ = (id) => document.getElementById(id);
const SAVE_KEY = 'colour-me-bad-v1';
const MAX_HINTS = 3;
const N = GRID_SIZE;
const TINT_BASE = '#FBF4E7';
const TINT_LIGHT = '#FFF9EF';
const REDUCED_MOTION = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

/* ---------- tiny colour helpers ---------- */
function parseHex(hex) {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
function mixHex(hex, baseHex, amount) {
  const a = parseHex(hex), b = parseHex(baseHex);
  const c = a.map((v, i) => Math.round(v + (b[i] - v) * amount));
  return '#' + c.map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('');
}
function luminance(hex) {
  const [r, g, b] = parseHex(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const textOn = (hex) => (luminance(hex) > 0.46 ? '#1c1512' : '#fff7ea');
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad2 = (n) => String(n).padStart(2, '0');
function formatTime(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/* ---------- plates + derived colour tints ---------- */
function decoratePlate(plate) {
  plate.colors.forEach((c) => {
    c.text = textOn(c.hex);
    c.tintSoft = mixHex(c.hex, TINT_BASE, 0.86);
    c.tintStrong = mixHex(c.hex, TINT_LIGHT, 0.42);
    c.tintMuted = mixHex(c.hex, TINT_BASE, 0.94);
    c.tintHover = mixHex(c.hex, TINT_LIGHT, 0.26);
    c.textStrong = textOn(c.tintStrong);
    c.textHover = textOn(c.tintHover);
  });
  return plate;
}
const PLATES = PUZZLES.map((p, i) => {
  const plate = parsePuzzle(p);
  plate.num = i + 1;
  return decoratePlate(plate);
});
const PLATE_BY_ID = new Map(PLATES.map((p) => [p.id, p]));

/* ---------- saved progress ---------- */
function defaultSave() {
  return { v: 1, ageOk: false, sound: true, lastId: PLATES[0].id, puzzles: {} };
}
function loadSave() {
  const base = defaultSave();
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return base;
    base.ageOk = parsed.ageOk === true;
    base.sound = parsed.sound !== false;
    base.lastId = PLATE_BY_ID.has(parsed.lastId) ? parsed.lastId : base.lastId;
    if (parsed.puzzles && typeof parsed.puzzles === 'object') {
      for (const id of Object.keys(parsed.puzzles)) {
        if (!PLATE_BY_ID.has(id)) continue;
        const rec = parsed.puzzles[id];
        if (!rec || typeof rec !== 'object') continue;
        base.puzzles[id] = {
          order: Array.isArray(rec.order) ? rec.order.slice(0, 2000) : [],
          hintsUsed: Number.isFinite(rec.hintsUsed) ? rec.hintsUsed : 0,
          elapsedMs: Number.isFinite(rec.elapsedMs) ? rec.elapsedMs : 0,
        };
      }
    }
    return base;
  } catch (_) {
    return base;
  }
}
const save = loadSave();
let soundOn = save.sound !== false;

/* ---------- runtime state ---------- */
let session = null;          // { plate, order, filled, hintsUsed, elapsedMs, activeColor, flashes }
let currentId = null;
let hoverCell = -1;
let drag = null;
let lastReset = null;        // in-memory snapshot so a wipe can be undone from the toast
let modalOpen = false;
let drawerOpen = false;
let panicOpen = false;
let gateOpen = !save.ageOk;
let gameInited = false;
let lastCheeky = '';
let completeTimer = 0;
let saveTimer = 0;
let toastTimer = 0;
let flashRaf = 0;
let paletteRows = [];
let dockChips = [];
let sidebarCards = new Map();

/* ---------- element references ---------- */
const app = $('app'), gate = $('gate'), gateMain = $('gateMain'), gateUnderPanel = $('gateUnderPanel');
const gateStart = $('gateStart'), gateUnder = $('gateUnder'), gateBack = $('gateBack');
const artCanvas = $('artCanvas'), easel = $('easel'), easelOuter = document.querySelector('.easel-outer');
const mainCtx = artCanvas.getContext('2d');
const plateKicker = $('plateKicker'), plateTitle = $('plateTitle'), plateSub = $('plateSub'), freshStamp = $('freshStamp');
const progressBar = $('progressBar'), progressFill = $('progressFill'), progressPct = $('progressPct'), progressCells = $('progressCells');
const canvasBadge = $('canvasBadge'), hintLine = $('hintLine');
const btnUndo = $('btnUndo'), btnHint = $('btnHint'), btnClear = $('btnClear'), btnReplay = $('btnReplay'), btnNext = $('btnNext'), hintBadge = $('hintBadge');
const paletteList = $('paletteList'), dockPalette = $('dockPalette'), panelCount = $('panelCount');
const cheekyPct = $('cheekyPct'), cheekyLine = $('cheekyLine'), dockCheeky = $('dockCheeky');
const statTime = $('statTime'), statHints = $('statHints'), statCells = $('statCells');
const certCount = $('certCount'), certTotal = $('certTotal'), platesCount = $('platesCount');
const plateList = $('plateList'), book = $('book'), bookClose = $('bookClose'), platesBtn = $('platesBtn'), scrim = $('scrim');
const soundBtn = $('soundBtn'), soundIcon = $('soundIcon'), soundLabel = $('soundLabel'), panicBtn = $('panicBtn'), panic = $('panic'), panicBack = $('panicBack');
const toastEl = $('toast'), toastText = $('toastText'), toastBtn = $('toastBtn');
const doneModal = $('doneModal'), doneClose = $('doneClose'), doneAdmire = $('doneAdmire'), doneNext = $('doneNext'), doneNextLabel = $('doneNextLabel'), modalScrim = $('modalScrim');
const doneKicker = $('doneKicker'), doneTitle = $('doneTitle'), doneVerdict = $('doneVerdict'), doneAll = $('doneAll'), doneTime = $('doneTime'), doneHints = $('doneHints'), doneCells = $('doneCells'), doneArt = $('doneArt'), confetti = $('confetti');
const modalCard = doneModal.querySelector('.modal-card');

/* ==========================================================================
   SOUND — tiny WebAudio synth, no assets needed
   ========================================================================== */
const Sound = {
  ctx: null,
  lastPaint: 0,
  ensure() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return this.ctx;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try { this.ctx = new AC(); } catch (_) { return null; }
    return this.ctx;
  },
  tone(freq, delay, dur, { type = 'sine', gain = 0.04, slideTo = null } = {}) {
    if (!soundOn) return;
    const ctx = this.ensure();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime + Math.max(0, delay);
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t0);
      if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(gain, t0 + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(g); g.connect(ctx.destination);
      osc.start(t0); osc.stop(t0 + dur + 0.035);
    } catch (_) { /* audio is a nice-to-have */ }
  },
  paint(colorIdx) {
    const now = performance.now();
    if (now - this.lastPaint < 32) return;
    this.lastPaint = now;
    const scale = [0, 2, 4, 7, 9, 12, 14, 16, 19];
    const semis = scale[colorIdx % scale.length];
    this.tone(392 * Math.pow(2, semis / 12), 0, 0.085, { type: 'triangle', gain: 0.032 });
  },
  click() { this.tone(620, 0, 0.05, { type: 'sine', gain: 0.028 }); },
  start() { this.tone(392, 0, 0.12, { type: 'triangle', gain: 0.035 }); this.tone(587.33, 0.09, 0.2, { type: 'triangle', gain: 0.035 }); },
  undo() { this.tone(330, 0, 0.11, { type: 'triangle', gain: 0.035, slideTo: 220 }); },
  hint() { [523.25, 659.25, 783.99].forEach((f, i) => this.tone(f, i * 0.065, 0.15, { type: 'sine', gain: 0.04 })); },
  colorDone() { this.tone(587.33, 0, 0.11, { type: 'triangle', gain: 0.042 }); this.tone(880, 0.085, 0.2, { type: 'triangle', gain: 0.042 }); },
  complete() {
    const notes = [523.25, 659.25, 783.99, 1046.5, 1318.51];
    notes.forEach((f, i) => {
      this.tone(f, i * 0.105, 0.25, { type: 'triangle', gain: 0.052 });
      this.tone(f / 2, i * 0.105, 0.25, { type: 'sine', gain: 0.026 });
    });
    this.tone(1567.98, 0.56, 0.5, { type: 'triangle', gain: 0.05 });
  },
};

/* ==========================================================================
   PIXEL ART PREVIEWS (thumbnails, gate collage, completion card)
   ========================================================================== */
function drawPixelArt(canvas, plate) {
  canvas.width = N; canvas.height = N;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      ctx.fillStyle = plate.colors[plate.grid[y * N + x]].hex;
      ctx.fillRect(x, y, 1, 1);
    }
  }
}

/* ==========================================================================
   PERSISTENCE
   ========================================================================== */
function snapshotSession() {
  if (!session) return;
  save.puzzles[session.plate.id] = {
    order: session.order.slice(),
    hintsUsed: session.hintsUsed,
    elapsedMs: session.elapsedMs,
  };
}
function saveNow() {
  clearTimeout(saveTimer); saveTimer = 0;
  snapshotSession();
  if (session) save.lastId = session.plate.id;
  try { localStorage.setItem(SAVE_KEY, JSON.stringify(save)); } catch (_) { /* private mode etc. */ }
}
function saveSoon() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = 0; saveNow(); }, 160);
}

/* ==========================================================================
   SESSION HELPERS
   ========================================================================== */
function sanitizeRecord(rec, total) {
  const clean = [];
  if (!rec || !Array.isArray(rec.order)) return { order: clean, hintsUsed: 0, elapsedMs: 0 };
  const seen = new Set();
  for (const value of rec.order) {
    if (!Number.isInteger(value) || value < 0 || value >= total || seen.has(value)) continue;
    seen.add(value); clean.push(value);
  }
  return {
    order: clean,
    hintsUsed: Math.min(MAX_HINTS, Math.max(0, Number.isFinite(rec.hintsUsed) ? Math.floor(rec.hintsUsed) : 0)),
    elapsedMs: Math.min(360000000, Math.max(0, Number.isFinite(rec.elapsedMs) ? Math.floor(rec.elapsedMs) : 0)),
  };
}
function makeSession(plate) {
  const rec = sanitizeRecord(save.puzzles[plate.id], plate.total);
  const filled = new Uint8Array(plate.total);
  const remaining = plate.totals.slice();
  for (const idx of rec.order) {
    filled[idx] = 1;
    remaining[plate.grid[idx]]--;
  }
  return {
    plate, order: rec.order, filled, remaining,
    hintsUsed: rec.hintsUsed, elapsedMs: rec.elapsedMs,
    activeColor: null, flashes: [],
  };
}
function isComplete() { return !!session && session.order.length === session.plate.total; }
function colorRemaining(colorIdx) {
  if (!session) return 0;
  const { grid } = session.plate, { filled } = session;
  let left = 0;
  for (let i = 0; i < grid.length; i++) if (grid[i] === colorIdx && !filled[i]) left++;
  return left;
}
function recordProgress(plateId) {
  if (session && session.plate.id === plateId) return { done: session.order.length, total: session.plate.total };
  const plate = PLATE_BY_ID.get(plateId);
  const rec = sanitizeRecord(save.puzzles[plateId], plate.total);
  return { done: rec.order.length, total: plate.total };
}
function completedCount() {
  let n = 0;
  for (const p of PLATES) if (recordProgress(p.id).done === p.total) n++;
  return n;
}
function nextPlateId(fromId) {
  const idx = PLATES.findIndex((p) => p.id === fromId);
  for (let step = 1; step <= PLATES.length; step++) {
    const cand = PLATES[(idx + step) % PLATES.length];
    if (recordProgress(cand.id).done < cand.total) return cand.id;
  }
  return PLATES[(idx + 1) % PLATES.length].id;
}
function cheekyText(filled, total) {
  if (filled === 0) return 'Blank slate. Innocent. For now.';
  if (filled === total) return "Certified filthy. We're so proud.";
  if (total - filled === 1) return 'One cell away from a happy ending.';
  const pct = (filled / total) * 100;
  if (pct >= 75) return "Don't stop now, you tease.";
  if (pct >= 50) return 'Halfway to trouble.';
  if (pct >= 25) return "Now we're getting somewhere.";
  if (pct >= 10) return 'Looking respectfully…';
  return "Ooh, you've started something.";
}

/* ==========================================================================
   RENDERING — canvas + pixel-art previews
   ========================================================================== */
const FONT_MONO = '"Space Mono", "DejaVu Sans Mono", Consolas, monospace';
let rafId = 0;
let resizeObs = null;
let lastTick = performance.now();
let tickSave = 0;
let confettiTimer = 0;
let nudgeTimer = 0;
let lastNudgeAt = 0;

function requestRender() {
  if (rafId) return;
  rafId = requestAnimationFrame((now) => {
    rafId = 0;
    drawCanvas(now);
    if (session && session.flashes.some((f) => now - f.start < f.dur)) requestRender();
  });
}

function resizeCanvas() {
  const cw = artCanvas.clientWidth, ch = artCanvas.clientHeight;
  if (!cw || !ch) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  const bw = Math.max(1, Math.round(cw * dpr));
  const bh = Math.max(1, Math.round(ch * dpr));
  if (artCanvas.width !== bw || artCanvas.height !== bh) {
    artCanvas.width = bw;
    artCanvas.height = bh;
  }
  requestRender();
}

function drawCanvas(now) {
  if (!session) return;
  const w = artCanvas.width, h = artCanvas.height;
  if (!w || !h) return;
  const ctx = mainCtx;
  const plate = session.plate;
  const grid = plate.grid;
  const colors = plate.colors;
  const cw = w / N, ch = h / N;
  const minCell = Math.min(cw, ch);
  const gap = Math.max(0.8, minCell * 0.05);
  const fontPx = Math.max(6, minCell * 0.46);
  const active = session.activeColor;

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.fillStyle = TINT_BASE;
  ctx.fillRect(0, 0, w, h);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `700 ${fontPx}px ${FONT_MONO}`;

  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const idx = y * N + x;
      const ci = grid[idx];
      const c = colors[ci];
      const px = x * cw, py = y * ch;
      if (session.filled[idx]) {
        ctx.fillStyle = c.hex;
        ctx.fillRect(px, py, cw + 0.5, ch + 0.5);
        continue;
      }
      const isActive = ci === active;
      const isHover = idx === hoverCell;
      let bg, txt;
      if (isActive) {
        bg = isHover ? c.tintHover : c.tintStrong;
        txt = isHover ? c.textHover : c.textStrong;
      } else if (isHover) {
        bg = c.tintSoft;
        txt = '#5b4a41';
      } else {
        bg = c.tintMuted;
        txt = '#95857a';
      }
      ctx.fillStyle = bg;
      ctx.fillRect(px + gap * 0.5, py + gap * 0.5, Math.max(0.5, cw - gap), Math.max(0.5, ch - gap));
      ctx.fillStyle = txt;
      ctx.fillText(String(ci + 1), px + cw / 2, py + ch * 0.52);
    }
  }

  if (session.flashes.length) {
    const still = [];
    for (const f of session.flashes) {
      const p = (now - f.start) / f.dur;
      if (p >= 1) continue;
      still.push(f);
      const x = f.idx % N, y = Math.floor(f.idx / N);
      const px = x * cw, py = y * ch;
      const ease = 1 - Math.max(0, p);
      ctx.fillStyle = `rgba(255, 249, 239, ${(0.8 * ease).toFixed(3)})`;
      ctx.fillRect(px, py, cw, ch);
      const ring = Math.max(1.6, minCell * 0.17 * ease + 0.8);
      ctx.strokeStyle = `rgba(255, 198, 63, ${(0.95 * ease).toFixed(3)})`;
      ctx.lineWidth = ring;
      ctx.strokeRect(px + ring / 2, py + ring / 2, Math.max(1, cw - ring), Math.max(1, ch - ring));
      ctx.strokeStyle = `rgba(28, 21, 18, ${(0.7 * ease).toFixed(3)})`;
      ctx.lineWidth = Math.max(1, ring * 0.4);
      ctx.strokeRect(px + ring * 0.8, py + ring * 0.8, Math.max(1, cw - ring * 1.6), Math.max(1, ch - ring * 1.6));
    }
    session.flashes = still;
  }
}

/* ==========================================================================
   SESSION PLAY ACTIONS
   ========================================================================== */
function firstAvailableColor() {
  if (!session) return null;
  for (let i = 0; i < session.remaining.length; i++) if (session.remaining[i] > 0) return i;
  return null;
}

function paintCell(idx) {
  if (!session || session.filled[idx]) return false;
  const plate = session.plate;
  const ci = plate.grid[idx];
  if (ci !== session.activeColor) return false;
  session.filled[idx] = 1;
  session.order.push(idx);
  session.remaining[ci]--;
  Sound.paint(ci);
  if (session.order.length === plate.total) {
    finishPlate();
    return true;
  }
  if (session.remaining[ci] === 0) {
    session.activeColor = firstAvailableColor();
    Sound.colorDone();
    if (session.activeColor !== null) {
      showToast(`${plate.colors[ci].name} is done — next up: ${plate.colors[session.activeColor].name}.`);
    }
  }
  saveSoon();
  refreshUI();
  return true;
}

function tryPaintIdx(idx) {
  if (!session || !canInteract() || idx < 0 || session.filled[idx]) return false;
  const ci = session.plate.grid[idx];
  if (ci !== session.activeColor) {
    showColorNudge(ci);
    return false;
  }
  return paintCell(idx);
}

function showColorNudge(ci) {
  if (!session) return;
  const now = performance.now();
  if (now - lastNudgeAt < 1300) return;
  lastNudgeAt = now;
  const active = session.activeColor;
  const c = session.plate.colors[ci];
  hintLine.textContent = `That's number ${ci + 1} (${c.name})${active !== null ? ` — you're holding number ${active + 1}` : ''}. Pick its colour first.`;
  clearTimeout(nudgeTimer);
  nudgeTimer = setTimeout(() => {
    nudgeTimer = 0;
    if (session) updateStageUI();
  }, 2400);
}

function finishPlate() {
  if (!session) return;
  const finishedId = session.plate.id;
  session.activeColor = null;
  clearTimeout(nudgeTimer); nudgeTimer = 0;
  hideToast();
  saveNow();
  refreshUI();
  Sound.complete();
  if (completeTimer) clearTimeout(completeTimer);
  completeTimer = setTimeout(() => {
    completeTimer = 0;
    if (session && session.plate.id === finishedId && isComplete()) openDoneModal();
  }, REDUCED_MOTION ? 140 : 760);
}

function doUndo() {
  if (!session || session.order.length === 0) return;
  if (completeTimer) { clearTimeout(completeTimer); completeTimer = 0; }
  if (modalOpen) closeDoneModal();
  const idx = session.order.pop();
  const ci = session.plate.grid[idx];
  session.filled[idx] = 0;
  session.remaining[ci]++;
  session.activeColor = ci;
  session.flashes = session.flashes.filter((f) => f.idx !== idx);
  clearTimeout(nudgeTimer); nudgeTimer = 0;
  Sound.undo();
  saveSoon();
  refreshUI();
}

function doHint() {
  if (!session || !canInteract() || session.hintsUsed >= MAX_HINTS) return;
  let active = session.activeColor;
  if (active === null) {
    active = firstAvailableColor();
    if (active === null) return;
    session.activeColor = active;
  }
  const plate = session.plate;
  const candidates = [];
  for (let i = 0; i < plate.grid.length; i++) {
    if (!session.filled[i] && plate.grid[i] === active) candidates.push(i);
  }
  if (!candidates.length) {
    const next = firstAvailableColor();
    if (next === null) return;
    session.activeColor = next;
    refreshUI();
    return;
  }
  const idx = candidates[Math.floor(Math.random() * candidates.length)];
  session.hintsUsed++;
  session.filled[idx] = 1;
  session.order.push(idx);
  session.remaining[active]--;
  session.flashes.push({ idx, start: performance.now(), dur: 720 });
  clearTimeout(nudgeTimer); nudgeTimer = 0;
  Sound.hint();
  if (session.order.length === plate.total) {
    finishPlate();
    return;
  }
  if (session.remaining[active] === 0) {
    session.activeColor = firstAvailableColor();
    if (session.activeColor !== null) {
      showToast(`${plate.colors[active].name} is done — next up: ${plate.colors[session.activeColor].name}.`);
    }
  }
  saveNow();
  refreshUI();
  requestRender();
}

function resetPlate() {
  if (!session) return;
  const plate = session.plate;
  if (completeTimer) { clearTimeout(completeTimer); completeTimer = 0; }
  if (modalOpen) closeDoneModal();
  const before = {
    plateId: plate.id,
    order: session.order.slice(),
    hintsUsed: session.hintsUsed,
    elapsedMs: session.elapsedMs,
    activeColor: session.activeColor,
  };
  const hadProgress = session.order.length > 0 || session.hintsUsed > 0 || session.elapsedMs >= 1000;
  session.order = [];
  session.filled = new Uint8Array(plate.total);
  session.remaining = plate.totals.slice();
  session.hintsUsed = 0;
  session.elapsedMs = 0;
  session.flashes = [];
  session.activeColor = firstAvailableColor();
  hoverCell = -1;
  drag = null;
  lastReset = hadProgress ? before : null;
  clearTimeout(nudgeTimer); nudgeTimer = 0;
  Sound.click();
  saveNow();
  refreshUI();
  requestRender();
  if (lastReset) {
    showToast('Plate wiped clean. Fresh start!', { label: 'Undo', action: undoReset, duration: 7000 });
  } else {
    showToast('Already a blank sheet, sugar.', { duration: 2200 });
  }
}

function undoReset() {
  if (!lastReset || !session || session.plate.id !== lastReset.plateId) return;
  const snap = lastReset;
  lastReset = null;
  if (completeTimer) { clearTimeout(completeTimer); completeTimer = 0; }
  const plate = session.plate;
  session.order = snap.order.slice();
  session.filled = new Uint8Array(plate.total);
  session.remaining = plate.totals.slice();
  for (const idx of session.order) {
    session.filled[idx] = 1;
    session.remaining[plate.grid[idx]]--;
  }
  session.hintsUsed = snap.hintsUsed;
  session.elapsedMs = snap.elapsedMs;
  session.flashes = [];
  hoverCell = -1;
  drag = null;
  if (isComplete()) {
    session.activeColor = null;
  } else if (snap.activeColor !== null && session.remaining[snap.activeColor] > 0) {
    session.activeColor = snap.activeColor;
  } else {
    session.activeColor = firstAvailableColor();
  }
  Sound.undo();
  saveNow();
  refreshUI();
  requestRender();
  showToast('Back exactly as you left it.', { duration: 2400 });
}

function selectColor(i) {
  if (!session) return;
  if (i < 0 || i >= session.plate.colors.length) return;
  if (isComplete()) return;
  if (session.remaining[i] === 0) {
    showToast(`${session.plate.colors[i].name} is already done — pick a colour with numbers left.`, { duration: 2200 });
    return;
  }
  if (session.activeColor === i) return;
  session.activeColor = i;
  clearTimeout(nudgeTimer); nudgeTimer = 0;
  Sound.click();
  refreshUI();
}

/* ==========================================================================
   UI REFRESH
   ========================================================================== */
function updateStageUI() {
  if (!session) return;
  const plate = session.plate;
  const done = session.order.length;
  const total = plate.total;
  const complete = done === total;
  const pct = Math.round((done / total) * 100);
  const ratio = done / total;

  progressFill.style.width = `${(ratio * 100).toFixed(2)}%`;
  progressPct.textContent = `${pct}%`;
  progressCells.textContent = `${done} / ${total} cells`;
  progressBar.setAttribute('aria-valuenow', String(pct));
  progressBar.setAttribute('aria-valuetext', `${done} of ${total} cells coloured`);

  freshStamp.textContent = complete ? 'Certified filthy' : (done === 0 ? 'Fresh sheet' : (pct < 50 ? 'In progress' : 'Getting saucy'));
  freshStamp.classList.toggle('done', complete);
  canvasBadge.hidden = !complete;

  const cheek = cheekyText(done, total);
  cheekyPct.textContent = `${pct}%`;
  if (cheek !== lastCheeky) {
    cheekyLine.textContent = cheek;
    dockCheeky.textContent = cheek;
    lastCheeky = cheek;
  } else {
    dockCheeky.textContent = cheek;
  }

  statTime.textContent = formatTime(session.elapsedMs);
  statHints.textContent = `${MAX_HINTS - session.hintsUsed} left`;
  statCells.textContent = `${total - done} left`;
  artCanvas.setAttribute('aria-label', `Colour-by-number canvas for ${plate.title}. ${done} of ${total} cells coloured.`);

  if (complete) {
    hintLine.textContent = "Certified filthy. Admire it, then go again if you've got stamina.";
  } else if (session.activeColor !== null) {
    const c = plate.colors[session.activeColor];
    hintLine.textContent = `Colour ${session.activeColor + 1} · ${c.name} selected. Drag across its numbers — or tap them one by one.`;
  } else {
    hintLine.textContent = 'Pick a colour, then drag across its numbers. No talent required.';
  }
}

function updatePaletteUI() {
  if (!session) return;
  const active = session.activeColor;
  const totals = session.plate.totals;
  paletteRows.forEach((row, i) => {
    const rem = session.remaining[i];
    const total = totals[i] || 1;
    const done = rem === 0;
    row.el.classList.toggle('active', i === active);
    row.el.classList.toggle('done', done);
    row.el.setAttribute('aria-pressed', i === active ? 'true' : 'false');
    row.count.textContent = done ? 'Done' : `${rem} left`;
    row.meter.style.width = `${Math.round(((total - rem) / total) * 100)}%`;
  });
  dockChips.forEach((chip, i) => {
    const rem = session.remaining[i];
    const done = rem === 0;
    chip.el.classList.toggle('active', i === active);
    chip.el.classList.toggle('done', done);
    chip.el.setAttribute('aria-pressed', i === active ? 'true' : 'false');
    chip.meta.textContent = done ? 'Done' : `${rem} left`;
  });
}

function updatePlateListUI() {
  for (const p of PLATES) {
    const card = sidebarCards.get(p.id);
    if (!card) continue;
    const rec = recordProgress(p.id);
    const complete = rec.done === rec.total;
    const active = !!session && session.plate.id === p.id;
    const pct = Math.round((rec.done / rec.total) * 100);
    card.el.classList.toggle('active', active);
    card.el.classList.toggle('done', complete);
    if (active) card.el.setAttribute('aria-current', 'true');
    else card.el.removeAttribute('aria-current');
    card.bar.style.width = `${pct}%`;
    card.pct.textContent = complete ? 'Done' : `${pct}%`;
    card.kicker.textContent = complete ? `Certified · ${p.tag}` : `Plate ${pad2(p.num)} · ${p.tag}`;
  }
}

function updateActionsUI() {
  if (!session) return;
  const complete = isComplete();
  const empty = session.order.length === 0;
  const noHints = session.hintsUsed >= MAX_HINTS;
  btnUndo.disabled = empty;
  btnHint.disabled = complete || noHints;
  btnHint.hidden = complete;
  btnClear.disabled = empty && session.elapsedMs < 1000;
  btnClear.hidden = complete;
  btnReplay.hidden = !complete;
  btnNext.hidden = !complete;
  hintBadge.textContent = String(MAX_HINTS - session.hintsUsed);
  btnHint.title = noHints
    ? 'No cheeky peeks left on this plate'
    : `Cheeky peek — fills one cell for you (H). ${MAX_HINTS - session.hintsUsed} left`;
  const nextId = nextPlateId(session.plate.id);
  const nextPlate = PLATE_BY_ID.get(nextId);
  if (nextPlate) btnNext.title = `Next up: ${nextPlate.title}`;
  if (complete) btnReplay.disabled = false;
}

function updateTopbarUI() {
  const done = completedCount();
  certCount.textContent = String(done);
  certTotal.textContent = String(PLATES.length);
  platesCount.textContent = `${done}/${PLATES.length}`;
}

function refreshUI() {
  if (!session) return;
  updateStageUI();
  updatePaletteUI();
  updatePlateListUI();
  updateActionsUI();
  updateTopbarUI();
  requestRender();
}

function rebuildPalette() {
  if (!session) return;
  const plate = session.plate;
  paletteList.innerHTML = '';
  dockPalette.innerHTML = '';
  paletteRows = [];
  dockChips = [];
  plate.colors.forEach((c, i) => {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'color-row';
    row.dataset.color = String(i);
    row.title = `Select colour ${i + 1}: ${c.name}`;
    row.innerHTML = `
      <span class="swatch" style="background:${c.hex};color:${c.text}">${i + 1}</span>
      <span class="color-info">
        <span class="color-name">${escapeHtml(c.name)}</span>
        <span class="color-sub">${c.hex.toUpperCase()} · ${plate.totals[i]} cells</span>
      </span>
      <span class="color-right">
        <span class="color-count"></span>
        <span class="color-meter"><i></i></span>
      </span>`;
    row.addEventListener('click', () => selectColor(i));
    paletteList.appendChild(row);
    paletteRows.push({
      el: row,
      count: row.querySelector('.color-count'),
      meter: row.querySelector('.color-meter i'),
    });

    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'dock-chip';
    chip.dataset.color = String(i);
    chip.title = `${i + 1} · ${c.name}`;
    chip.setAttribute('aria-label', `Colour ${i + 1}: ${c.name}`);
    chip.innerHTML = `<span class="dock-swatch" style="background:${c.hex};color:${c.text}">${i + 1}</span><span class="dock-meta"></span>`;
    chip.addEventListener('click', () => selectColor(i));
    dockPalette.appendChild(chip);
    dockChips.push({ el: chip, meta: chip.querySelector('.dock-meta') });
  });
  panelCount.textContent = `${plate.colors.length} colours`;
}

function buildPlateList() {
  plateList.innerHTML = '';
  sidebarCards = new Map();
  PLATES.forEach((p) => {
    const wrap = document.createElement('div');
    wrap.setAttribute('role', 'listitem');
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'plate-card';
    card.dataset.plate = p.id;
    card.title = `Open plate ${pad2(p.num)}: ${p.title}`;
    card.innerHTML = `
      <span class="thumb">
        <canvas width="${N}" height="${N}" aria-hidden="true"></canvas>
        <span class="thumb-check"><svg class="icon"><use href="#i-check"/></svg></span>
      </span>
      <span class="pc-body">
        <span class="pc-kicker"></span>
        <span class="pc-title">${escapeHtml(p.title)}</span>
        <span class="pc-foot">
          <span class="pc-bar"><i></i></span>
          <span class="pc-pct">0%</span>
        </span>
      </span>`;
    drawPixelArt(card.querySelector('canvas'), p);
    card.addEventListener('click', () => {
      Sound.click();
      if (!session || session.plate.id !== p.id) setPlate(p.id);
      setDrawer(false);
    });
    wrap.appendChild(card);
    plateList.appendChild(wrap);
    sidebarCards.set(p.id, {
      el: card,
      bar: card.querySelector('.pc-bar i'),
      pct: card.querySelector('.pc-pct'),
      kicker: card.querySelector('.pc-kicker'),
    });
  });
}

/* ==========================================================================
   PLATE SWITCHING + GAME INIT
   ========================================================================== */
function setPlate(id) {
  const plate = PLATE_BY_ID.get(id) || PLATES[0];
  if (completeTimer) { clearTimeout(completeTimer); completeTimer = 0; }
  clearTimeout(nudgeTimer); nudgeTimer = 0;
  if (session) snapshotSession();
  hideToast();
  lastReset = null;
  currentId = plate.id;
  save.lastId = plate.id;
  session = makeSession(plate);
  session.activeColor = session.order.length === plate.total ? null : firstAvailableColor();
  hoverCell = -1;
  drag = null;
  plateKicker.textContent = `Plate ${pad2(plate.num)} / ${pad2(PLATES.length)} · ${plate.tag}`;
  plateTitle.textContent = plate.title;
  plateSub.textContent = plate.tagline;
  rebuildPalette();
  refreshUI();
  saveNow();
  resizeCanvas();
}

function updateSoundUI() {
  soundBtn.setAttribute('aria-pressed', soundOn ? 'true' : 'false');
  soundIcon.setAttribute('href', soundOn ? '#i-sound-on' : '#i-sound-off');
  soundLabel.textContent = soundOn ? 'Sound on' : 'Sound off';
  soundBtn.title = `Toggle sound (M) — currently ${soundOn ? 'on' : 'off'}`;
}

function toggleSound() {
  soundOn = !soundOn;
  save.sound = soundOn;
  updateSoundUI();
  if (soundOn) {
    Sound.ensure();
    Sound.click();
  }
  saveNow();
}

/* ---------- toast ---------- */
function showToast(message, opts = {}) {
  const { label = null, action = null, duration = 2600 } = opts;
  clearTimeout(toastTimer);
  toastTimer = 0;
  toastText.textContent = message;
  if (label && typeof action === 'function') {
    toastBtn.hidden = false;
    toastBtn.textContent = label;
    toastBtn.onclick = () => {
      hideToast();
      action();
    };
    toastEl.classList.remove('no-btn');
  } else {
    toastBtn.hidden = true;
    toastBtn.onclick = null;
    toastEl.classList.add('no-btn');
  }
  toastEl.hidden = false;
  toastEl.style.animation = 'none';
  void toastEl.offsetWidth;
  toastEl.style.animation = '';
  if (duration > 0) toastTimer = setTimeout(hideToast, duration);
}

function hideToast() {
  clearTimeout(toastTimer);
  toastTimer = 0;
  toastEl.hidden = true;
  toastBtn.onclick = null;
}

/* ---------- completion modal + confetti ---------- */
function openDoneModal() {
  if (!session) return;
  const plate = session.plate;
  const allDone = completedCount() === PLATES.length;
  doneKicker.textContent = `Plate complete · ${pad2(plate.num)} / ${pad2(PLATES.length)}`;
  doneTitle.textContent = plate.title;
  doneVerdict.textContent = plate.verdict;
  doneAll.hidden = !allDone;
  doneTime.textContent = formatTime(session.elapsedMs);
  doneHints.textContent = String(session.hintsUsed);
  doneCells.textContent = String(session.order.length);
  drawPixelArt(doneArt, plate);
  const nextP = PLATE_BY_ID.get(nextPlateId(plate.id));
  doneNextLabel.textContent = 'Next plate';
  doneNext.title = nextP ? `Next up: ${nextP.title}` : '';
  modalOpen = true;
  doneModal.hidden = false;
  launchConfetti();
  doneNext.focus({ preventScroll: true });
}

function closeDoneModal() {
  if (!modalOpen) return;
  const hadFocus = doneModal.contains(document.activeElement);
  modalOpen = false;
  doneModal.hidden = true;
  clearTimeout(confettiTimer);
  confettiTimer = 0;
  confetti.innerHTML = '';
  lastTick = performance.now();
  if (hadFocus) {
    const target = !btnNext.hidden ? btnNext : (!btnUndo.hidden && !btnUndo.disabled ? btnUndo : null);
    if (target) target.focus({ preventScroll: true });
  }
}

function launchConfetti() {
  confetti.innerHTML = '';
  clearTimeout(confettiTimer);
  confettiTimer = 0;
  if (REDUCED_MOTION) return;
  const colors = ['#ff4f3d', '#ffc63f', '#ff7da6', '#2e4be0', '#2f8f58', '#fff2da', '#1c1512'];
  const frag = document.createDocumentFragment();
  for (let i = 0; i < 84; i++) {
    const bit = document.createElement('i');
    const size = 6 + Math.random() * 8;
    const square = Math.random() > 0.35;
    bit.style.left = `${(Math.random() * 100).toFixed(2)}%`;
    bit.style.width = `${size.toFixed(1)}px`;
    bit.style.height = `${(square ? size : size * 2).toFixed(1)}px`;
    bit.style.background = colors[i % colors.length];
    if (!square) bit.style.borderRadius = '50%';
    bit.style.animationDuration = `${(2.1 + Math.random() * 1.8).toFixed(2)}s`;
    bit.style.animationDelay = `${(Math.random() * 0.7).toFixed(2)}s`;
    bit.style.setProperty('--drift', `${((Math.random() - 0.5) * 260).toFixed(0)}px`);
    bit.style.setProperty('--spin', `${(Math.random() * 900 - 450).toFixed(0)}deg`);
    frag.appendChild(bit);
  }
  confetti.appendChild(frag);
  confettiTimer = setTimeout(() => {
    confetti.innerHTML = '';
    confettiTimer = 0;
  }, 4600);
}

/* ---------- mobile drawer ---------- */
function setDrawer(open) {
  if (drawerOpen === open) return;
  drawerOpen = open;
  book.classList.toggle('open', open);
  platesBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open) {
    scrim.hidden = false;
    requestAnimationFrame(() => {
      if (drawerOpen) scrim.classList.add('show');
    });
  } else {
    scrim.classList.remove('show');
    scrim.hidden = true;
  }
}

/* ---------- panic / boss key ---------- */
function openPanic() {
  if (gateOpen || !gameInited) return;
  panicOpen = true;
  panic.hidden = false;
  if (document.activeElement && typeof document.activeElement.blur === 'function') document.activeElement.blur();
  panicBack.focus({ preventScroll: true });
}

function closePanic() {
  if (!panicOpen) return;
  panicOpen = false;
  panic.hidden = true;
  lastTick = performance.now();
}

/* ---------- canvas pointer input ---------- */
function canInteract() {
  return !!session && !gateOpen && !panicOpen && !modalOpen && !isComplete();
}

function cellFromPoint(clientX, clientY) {
  const rect = artCanvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return -1;
  const x = Math.floor(((clientX - rect.left) / rect.width) * N);
  const y = Math.floor(((clientY - rect.top) / rect.height) * N);
  if (x < 0 || y < 0 || x >= N || y >= N) return -1;
  return y * N + x;
}

function lineCells(from, to) {
  let x0 = from % N;
  let y0 = Math.floor(from / N);
  const x1 = to % N;
  const y1 = Math.floor(to / N);
  const dx = Math.abs(x1 - x0);
  const sx = x0 < x1 ? 1 : -1;
  const dy = -Math.abs(y1 - y0);
  const sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  const cells = [];
  while (true) {
    const idx = y0 * N + x0;
    if (idx !== from) cells.push(idx);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x0 += sx; }
    if (e2 <= dx) { err += dx; y0 += sy; }
  }
  return cells;
}

function onPointerDown(e) {
  if (!canInteract()) return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  const idx = cellFromPoint(e.clientX, e.clientY);
  if (idx < 0) return;
  e.preventDefault();
  try { artCanvas.setPointerCapture(e.pointerId); } catch (_) { /* older browsers */ }
  drag = { pointerId: e.pointerId, lastIdx: idx };
  hoverCell = idx;
  tryPaintIdx(idx);
  requestRender();
}

function onPointerMove(e) {
  if (!session) return;
  const idx = cellFromPoint(e.clientX, e.clientY);
  const prevHover = hoverCell;
  hoverCell = idx;
  if (drag && drag.pointerId === e.pointerId) {
    if (!canInteract()) {
      drag = null;
    } else {
      e.preventDefault();
      if (idx < 0) {
        drag.lastIdx = -1;
      } else if (idx !== drag.lastIdx) {
        if (drag.lastIdx >= 0) {
          for (const cell of lineCells(drag.lastIdx, idx)) {
            if (!canInteract()) break;
            tryPaintIdx(cell);
          }
        } else {
          tryPaintIdx(idx);
        }
        drag.lastIdx = idx;
      }
    }
  }
  if (prevHover !== hoverCell || drag) requestRender();
}

function onPointerUp(e) {
  if (!drag || drag.pointerId !== e.pointerId) return;
  try {
    if (artCanvas.hasPointerCapture(e.pointerId)) artCanvas.releasePointerCapture(e.pointerId);
  } catch (_) { /* ignore */ }
  drag = null;
  requestRender();
}

function onPointerLeave() {
  if (drag) return;
  if (hoverCell !== -1) {
    hoverCell = -1;
    requestRender();
  }
}

/* ---------- timer ---------- */
function tick() {
  const now = performance.now();
  const dt = Math.min(1500, Math.max(0, now - lastTick));
  lastTick = now;
  if (!session || !gameInited || gateOpen || panicOpen || modalOpen || document.hidden || isComplete()) return;
  session.elapsedMs += dt;
  statTime.textContent = formatTime(session.elapsedMs);
  btnClear.disabled = session.order.length === 0 && session.elapsedMs < 1000;
  tickSave = (tickSave + 1) % 20;
  if (tickSave === 0) saveSoon();
}

/* ==========================================================================
   EVENT BINDING + BOOT
   ========================================================================== */
function bindGateEvents() {
  gateStart.addEventListener('click', () => {
    if (!gateOpen) return;
    Sound.ensure();
    Sound.start();
    enterGame();
  });
  gateUnder.addEventListener('click', () => {
    gateMain.hidden = true;
    gateUnderPanel.hidden = false;
    gateBack.focus({ preventScroll: true });
  });
  gateBack.addEventListener('click', () => {
    gateUnderPanel.hidden = true;
    gateMain.hidden = false;
    gateStart.focus({ preventScroll: true });
  });
}

function buildGateArt() {
  document.querySelectorAll('canvas[data-gate-art]').forEach((canvas) => {
    const plate = PLATE_BY_ID.get(canvas.dataset.gateArt);
    if (plate) drawPixelArt(canvas, plate);
  });
}

function bindGameEvents() {
  btnUndo.addEventListener('click', doUndo);
  btnHint.addEventListener('click', doHint);
  btnClear.addEventListener('click', resetPlate);
  btnReplay.addEventListener('click', resetPlate);
  btnNext.addEventListener('click', () => {
    if (!session) return;
    Sound.click();
    setPlate(nextPlateId(session.plate.id));
  });
  soundBtn.addEventListener('click', toggleSound);
  panicBtn.addEventListener('click', openPanic);
  panicBack.addEventListener('click', closePanic);
  platesBtn.addEventListener('click', () => setDrawer(!drawerOpen));
  bookClose.addEventListener('click', () => setDrawer(false));
  scrim.addEventListener('click', () => setDrawer(false));
  doneClose.addEventListener('click', closeDoneModal);
  modalScrim.addEventListener('click', closeDoneModal);
  doneAdmire.addEventListener('click', closeDoneModal);
  doneNext.addEventListener('click', () => {
    if (!session) return;
    const nextId = nextPlateId(session.plate.id);
    Sound.click();
    closeDoneModal();
    setPlate(nextId);
  });
  artCanvas.addEventListener('pointerdown', onPointerDown);
  artCanvas.addEventListener('pointermove', onPointerMove);
  artCanvas.addEventListener('pointerup', onPointerUp);
  artCanvas.addEventListener('pointercancel', onPointerUp);
  artCanvas.addEventListener('pointerleave', onPointerLeave);
  artCanvas.addEventListener('lostpointercapture', onPointerUp);
  artCanvas.addEventListener('contextmenu', (e) => e.preventDefault());
  window.addEventListener('resize', () => {
    if (drawerOpen && window.innerWidth > 1120) setDrawer(false);
    resizeCanvas();
  });
}

function bindGlobalKeys() {
  document.addEventListener('keydown', (e) => {
    const k = (e.key || '').toLowerCase();
    if (e.key === 'Escape') {
      if (panicOpen) { e.preventDefault(); closePanic(); return; }
      if (modalOpen) { e.preventDefault(); closeDoneModal(); return; }
      if (drawerOpen) { e.preventDefault(); setDrawer(false); return; }
      if (gateOpen || !gameInited) return;
      e.preventDefault();
      openPanic();
      return;
    }
    if (gateOpen || panicOpen || modalOpen || !gameInited) return;
    const target = e.target;
    const tag = target && target.tagName ? target.tagName : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (target && target.isContentEditable)) return;
    const mod = e.metaKey || e.ctrlKey;
    if (k === 'z' && !e.altKey) {
      e.preventDefault();
      doUndo();
      return;
    }
    if (mod || e.altKey) return;
    if (k === 'h') {
      e.preventDefault();
      doHint();
    } else if (k === 'm') {
      e.preventDefault();
      toggleSound();
    } else if (/^[1-9]$/.test(e.key)) {
      const idx = Number(e.key) - 1;
      if (session && idx < session.plate.colors.length) {
        e.preventDefault();
        selectColor(idx);
      }
    }
  });
  window.addEventListener('pagehide', () => {
    if (gameInited) saveNow();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (gameInited) saveNow();
    } else {
      lastTick = performance.now();
    }
  });
}

function initGame() {
  if (gameInited) return;
  gameInited = true;
  buildPlateList();
  bindGameEvents();
  updateSoundUI();
  setPlate(save.lastId || PLATES[0].id);
  if (typeof ResizeObserver !== 'undefined') {
    resizeObs = new ResizeObserver(() => resizeCanvas());
    resizeObs.observe(easel);
  }
  lastTick = performance.now();
  setInterval(tick, 250);
  if (document.fonts && typeof document.fonts.load === 'function') {
    document.fonts.load('700 12px "Space Mono"').then(() => requestRender()).catch(() => {});
    if (document.fonts.ready) document.fonts.ready.then(() => requestRender()).catch(() => {});
  }
}

function enterGame() {
  save.ageOk = true;
  gateOpen = false;
  app.hidden = false;
  document.body.classList.remove('gate-open');
  if (!gameInited) initGame();
  try { localStorage.setItem(SAVE_KEY, JSON.stringify(save)); } catch (_) { /* ignore */ }
  if (REDUCED_MOTION) {
    gate.hidden = true;
  } else {
    gate.classList.add('gate--leaving');
    setTimeout(() => {
      gate.hidden = true;
      gate.classList.remove('gate--leaving');
    }, 300);
  }
  resizeCanvas();
}

function boot() {
  buildGateArt();
  bindGateEvents();
  bindGlobalKeys();
  if (save.ageOk) {
    gateOpen = false;
    gate.hidden = true;
    document.body.classList.remove('gate-open');
    app.hidden = false;
    initGame();
  } else {
    gateOpen = true;
    gate.hidden = false;
    gateMain.hidden = false;
    gateUnderPanel.hidden = true;
    app.hidden = true;
  }
}

boot();
