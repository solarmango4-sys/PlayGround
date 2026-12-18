/* iroha · Number to Colour — gameplay engine */
(function () {
  'use strict';

  const ART = Array.isArray(window.IROHA_ARTWORKS) ? window.IROHA_ARTWORKS : [];
  const STORE_KEY = 'iroha.colour.v1';
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const RING_C = 2 * Math.PI * 42;
  const MAX_HINTS = 3;

  const $ = function (id) { return document.getElementById(id); };

  let store = loadStore();
  let state = null;
  let loadToken = 0;
  let completionTimer = null;
  let helperTimer = null;
  let helperUntil = 0;
  let toastTimer = null;
  let confettiTimer = null;
  let galleryToken = 0;
  let openModalId = null;
  let modalReturnFocus = null;
  let audioCtx = null;

  const pointer = {
    active: false,
    id: null,
    slipped: false,
    lastIdx: -1,
    filledAny: false
  };

  const templateCache = new Map();

  /* ─── Utilities ─────────────────────────────────────────────── */

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function wait(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function clamp(n, min, max) {
    return Math.min(max, Math.max(min, n));
  }

  function formatTime(totalSeconds) {
    const s = Math.max(0, Math.floor(totalSeconds || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return String(m).padStart(2, '0') + ':' + String(r).padStart(2, '0');
  }

  function hexToRgb(hex) {
    let h = String(hex || '').replace('#', '').trim();
    if (h.length === 3) h = h.split('').map(function (c) { return c + c; }).join('');
    if (h.length !== 6) return { r: 255, g: 255, b: 255 };
    const n = parseInt(h, 16);
    if (Number.isNaN(n)) return { r: 255, g: 255, b: 255 };
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }

  function contrastInk(hex) {
    const c = hexToRgb(hex);
    const lin = function (v) {
      const x = v / 255;
      return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
    };
    const L = 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
    return L > 0.46 ? '#2a1930' : '#fff8ed';
  }

  function closestCell(el) {
    let node = el;
    while (node && node !== document) {
      if (node.classList && node.classList.contains && node.classList.contains('cell')) return node;
      node = node.parentNode;
    }
    return null;
  }

  /* ─── Persistence ───────────────────────────────────────────── */

  function blankStore() {
    return { version: 1, sound: true, current: 'kitsune', art: {} };
  }

  function loadStore() {
    const base = blankStore();
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (!raw) return base;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return base;
      base.sound = parsed.sound !== false;
      if (typeof parsed.current === 'string' || typeof parsed.current === 'number') base.current = parsed.current;
      if (parsed.art && typeof parsed.art === 'object' && !Array.isArray(parsed.art)) base.art = parsed.art;
    } catch (err) { /* storage unavailable — play in memory */ }
    return base;
  }

  function saveStore() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(store)); } catch (err) { /* ignore */ }
  }

  function getRec(id) {
    let rec = store.art[id];
    if (!rec || typeof rec !== 'object') {
      rec = {};
      store.art[id] = rec;
    }
    if (!rec.fills || typeof rec.fills !== 'object' || Array.isArray(rec.fills)) rec.fills = {};
    if (!Array.isArray(rec.history)) rec.history = [];
    rec.elapsed = Number.isFinite(Number(rec.elapsed)) && Number(rec.elapsed) > 0 ? Math.floor(Number(rec.elapsed)) : 0;
    rec.slips = Number.isFinite(Number(rec.slips)) && Number(rec.slips) > 0 ? Math.floor(Number(rec.slips)) : 0;
    rec.hintsUsed = Math.min(MAX_HINTS, Math.max(0, Number.isFinite(Number(rec.hintsUsed)) ? Math.floor(Number(rec.hintsUsed)) : 0));
    rec.bestStars = Math.min(3, Math.max(0, Number.isFinite(Number(rec.bestStars)) ? Math.floor(Number(rec.bestStars)) : 0));
    rec.bestTime = Number.isFinite(Number(rec.bestTime)) && Number(rec.bestTime) > 0 ? Math.floor(Number(rec.bestTime)) : 0;
    rec.selected = Number.isFinite(Number(rec.selected)) && Number(rec.selected) > 0 ? Math.floor(Number(rec.selected)) : null;
    return rec;
  }

  function isUnlocked(index) {
    if (index <= 0) return true;
    if (index >= ART.length) return false;
    const prev = ART[index - 1];
    return Boolean(prev && getRec(prev.id).bestStars > 0);
  }

  function persist() {
    if (!state || !state.ready) return;
    const rec = getRec(state.art.id);
    rec.fills = Object.fromEntries(state.fills);
    rec.history = state.history.map(function (h) { return { i: h.i, k: h.k }; });
    rec.elapsed = state.elapsed;
    rec.slips = state.slips;
    rec.hintsUsed = state.hintsUsed;
    rec.selected = state.selected;
    store.current = state.art.id;
    saveStore();
  }

  /* ─── Sound ─────────────────────────────────────────────────── */

  function ensureAudio() {
    if (!store.sound) return null;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      return audioCtx;
    } catch (err) { return null; }
  }

  function tone(freq, duration, type, gain, delay) {
    const ctx = ensureAudio();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime + (delay || 0);
      const osc = ctx.createOscillator();
      const amp = ctx.createGain();
      osc.type = type || 'sine';
      osc.frequency.setValueAtTime(freq, t0);
      amp.gain.setValueAtTime(0.0001, t0);
      amp.gain.exponentialRampToValueAtTime(gain || 0.03, t0 + 0.015);
      amp.gain.exponentialRampToValueAtTime(0.0001, t0 + (duration || 0.1));
      osc.connect(amp);
      amp.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + (duration || 0.1) + 0.03);
    } catch (err) { /* audio is a nicety */ }
  }

  function playSelect() { tone(540, 0.055, 'sine', 0.016); }
  function playUndo() { tone(340, 0.07, 'sine', 0.022); tone(260, 0.09, 'sine', 0.018, 0.055); }
  function playFill(colorId) {
    const base = 350 + (Number(colorId) || 1) * 34;
    tone(base, 0.11, 'triangle', 0.03);
    tone(base * 1.5, 0.08, 'sine', 0.012, 0.015);
  }
  function playSlip() { tone(190, 0.12, 'triangle', 0.028); tone(140, 0.15, 'triangle', 0.022, 0.07); }
  function playHint() { tone(740, 0.12, 'sine', 0.03); tone(988, 0.18, 'sine', 0.026, 0.09); }
  function playComplete() {
    [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach(function (f, i) {
      tone(f, 0.32, 'triangle', 0.032, i * 0.1);
    });
    tone(261.63, 0.5, 'sine', 0.024, 0.05);
  }

  function updateSoundBtn() {
    const btn = $('soundBtn');
    const use = $('soundIconUse');
    if (!btn || !use) return;
    use.setAttribute('href', store.sound ? '#i-sound' : '#i-muted');
    btn.setAttribute('aria-label', store.sound ? 'Mute sound' : 'Unmute sound');
    btn.title = store.sound ? 'Sound on' : 'Sound off';
  }

  function toggleSound() {
    store.sound = !store.sound;
    saveStore();
    updateSoundBtn();
    if (store.sound) { ensureAudio(); playSelect(); }
    showToast(store.sound ? 'Sound on' : 'Sound off');
  }

  /* ─── Toast, modal, helper ──────────────────────────────────── */

  function showToast(msg, kind, duration) {
    const el = $('toast');
    if (!el) return;
    clearTimeout(toastTimer);
    el.textContent = msg;
    el.className = ('toast show ' + (kind || '')).trim();
    toastTimer = setTimeout(function () { el.className = 'toast'; }, duration || 2300);
  }

  const MODAL_IDS = ['helpModal', 'completeModal', 'galleryModal'];

  function hideModal(id) {
    const modal = $(id);
    if (!modal || modal.hidden) return;
    modal.classList.remove('is-open');
    modal.hidden = true;
    if (openModalId === id) {
      openModalId = null;
      document.body.classList.remove('modal-open');
      const restore = modalReturnFocus;
      modalReturnFocus = null;
      if (restore && restore.isConnected && typeof restore.focus === 'function') {
        try { restore.focus({ preventScroll: true }); } catch (err) { /* ignore */ }
      }
    }
  }

  function hideAllModals() {
    MODAL_IDS.forEach(hideModal);
  }

  function showModal(id) {
    const modal = $(id);
    if (!modal) return;
    MODAL_IDS.forEach(function (other) { if (other !== id) hideModal(other); });
    if (openModalId !== id) {
      modalReturnFocus = document.activeElement && document.activeElement.focus ? document.activeElement : null;
    }
    modal.hidden = false;
    void modal.offsetWidth;
    modal.classList.add('is-open');
    openModalId = id;
    document.body.classList.add('modal-open');
    const focusTarget = modal.querySelector('[data-autofocus]') || modal.querySelector('.modal-close') || modal.querySelector('button');
    if (focusTarget) {
      setTimeout(function () {
        if (openModalId === id) {
          try { focusTarget.focus({ preventScroll: true }); } catch (err) { /* ignore */ }
        }
      }, 45);
    }
  }

  function flashHelper(text, ms) {
    const el = $('helperText');
    if (!el) return;
    el.textContent = text;
    helperUntil = Date.now() + (ms || 2200);
    clearTimeout(helperTimer);
    helperTimer = setTimeout(function () {
      helperUntil = 0;
      if (state) updateHelper();
    }, ms || 2200);
  }

  function updateHelper() {
    if (!state || Date.now() < helperUntil) return;
    const el = $('helperText');
    if (!el) return;
    let msg;
    if (state.loading) {
      msg = 'Preparing your canvas…';
    } else if (!state.ready) {
      msg = "This canvas didn't load — give it another try.";
    } else if (state.completed) {
      msg = 'Beautiful work — try another canvas from the collection.';
    } else if (state.fills.size === 0) {
      msg = 'Pick a colour, tap matching numbers, drag to paint a stroke.';
    } else {
      const pal = state.art.palette.find(function (c) { return c.id === state.selected; });
      const counts = getColorCounts();
      const rem = counts.rem.get(state.selected) || 0;
      msg = rem > 0
        ? 'Painting with ' + (pal ? pal.name : 'colour') + '. Tap or drag across any cell marked ' + (pal ? pal.id : '') + '.'
        : 'That colour is finished — pick another swatch.';
    }
    el.textContent = msg;
  }

  /* ─── Sound & theme metadata ────────────────────────────────── */

  function applyArtMeta(art) {
    document.body.dataset.canvas = art.id;
    document.documentElement.style.setProperty('--glow', art.theme.glow);
    document.documentElement.style.setProperty('--glow2', art.theme.glow2);
    document.documentElement.style.setProperty('--tint', art.theme.tint);
    $('stageEyebrow').textContent = 'Canvas ' + art.number + ' · ' + art.kicker;
    $('stageTitle').innerHTML = escapeHtml(art.titleLead) + ' <em>' + escapeHtml(art.titleAccent) + '</em>';
    $('noteIndex').textContent = art.number;
    $('noteText').textContent = art.note;
    $('noteTags').innerHTML = art.tags.map(function (tag) {
      return '<span class="tag">' + escapeHtml(tag) + '</span>';
    }).join('');
    $('paletteTotal').textContent = art.palette.length + ' colours';
    document.title = art.fullTitle + ' · iroha Number to Colour';
  }

  /* ─── Navigation ────────────────────────────────────────────── */

  function buildNav() {
    const nav = $('levelNav');
    if (!nav) return;
    nav.innerHTML = ART.map(function (art, i) {
      return '<button class="level-btn" type="button" data-level="' + i + '">' +
        '<span class="level-no">' + escapeHtml(art.number) + '</span>' +
        '<span class="level-name">' + escapeHtml(art.navName) + '</span>' +
        '<svg class="icon level-lock" aria-hidden="true"><use href="#i-lock"/></svg>' +
        '<svg class="icon level-star" aria-hidden="true"><use href="#i-star"/></svg>' +
        '</button>';
    }).join('');
  }

  function updateNav() {
    document.querySelectorAll('.level-btn').forEach(function (btn) {
      const i = Number(btn.dataset.level);
      const art = ART[i];
      if (!art) return;
      const rec = getRec(art.id);
      const locked = !isUnlocked(i);
      const mastered = rec.bestStars > 0;
      const active = Boolean(state && state.index === i);
      btn.classList.toggle('locked', locked);
      btn.classList.toggle('mastered', mastered);
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-disabled', locked ? 'true' : 'false');
      if (active) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
      btn.title = locked
        ? 'Finish ' + (ART[i - 1] ? ART[i - 1].fullTitle : 'the previous canvas') + ' to unlock'
        : 'Open ' + art.fullTitle;
    });
  }

  /* ─── Palette & progress UI ─────────────────────────────────── */

  function getColorCounts() {
    const rem = new Map();
    const total = new Map();
    if (!state) return { rem: rem, total: total };
    state.art.palette.forEach(function (c) { rem.set(c.id, 0); total.set(c.id, 0); });
    if (state.cells && state.cells.length) {
      state.cells.forEach(function (cell, i) {
        const id = Number(cell.dataset.c);
        if (!rem.has(id)) return;
        total.set(id, total.get(id) + 1);
        if (!state.fills.has(i)) rem.set(id, rem.get(id) + 1);
      });
    }
    return { rem: rem, total: total };
  }

  function renderPalette() {
    const list = $('paletteList');
    if (!list || !state) return;
    list.innerHTML = state.art.palette.map(function (c) {
      return '<button class="swatch" type="button" data-color="' + c.id + '" ' +
        'style="--swatch:' + c.hex + ';--chip-ink:' + contrastInk(c.hex) + '" ' +
        'aria-pressed="false" aria-label="Number ' + c.id + ', ' + escapeHtml(c.name) + '">' +
        '<span class="swatch-chip">' + c.id + '</span>' +
        '<span class="swatch-meta"><strong>' + escapeHtml(c.name) + '</strong><span class="swatch-rem">—</span></span>' +
        '<span class="swatch-done" aria-hidden="true"><svg class="icon"><use href="#i-check"/></svg></span>' +
        '</button>';
    }).join('');
    updatePaletteState();
  }

  function updatePaletteState() {
    if (!state) return;
    const list = $('paletteList');
    if (!list) return;
    const counts = getColorCounts();
    const loaded = state.cells.length > 0;
    state.art.palette.forEach(function (c) {
      const btn = list.querySelector('.swatch[data-color="' + c.id + '"]');
      if (!btn) return;
      const rem = counts.rem.get(c.id) || 0;
      const done = loaded && rem === 0;
      const active = state.selected === c.id;
      btn.classList.toggle('active', active);
      btn.classList.toggle('done', done);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      const remEl = btn.querySelector('.swatch-rem');
      if (remEl) remEl.textContent = loaded ? (done ? 'Done' : rem + ' left') : '—';
      btn.setAttribute('aria-label', 'Number ' + c.id + ', ' + c.name + ', ' +
        (loaded ? (done ? 'complete' : rem + (rem === 1 ? ' cell left' : ' cells left')) : 'loading'));
    });
  }

  function updateMatchState() {
    if (!state || !state.cells) return;
    const sel = String(state.selected);
    state.cells.forEach(function (cell, i) {
      const match = Boolean(state.ready && !state.completed && !state.fills.has(i) && cell.dataset.c === sel);
      cell.classList.toggle('match', match);
    });
  }

  function updateProgressUI() {
    if (!state) return;
    const total = state.cells.length || state.art.cells || 0;
    const filled = state.ready ? state.fills.size : 0;
    const ratio = total ? filled / total : 0;
    const pct = Math.round(ratio * 100);

    $('percentPill').textContent = pct + '%';
    $('ringPercent').textContent = pct + '%';
    const ring = $('ringFill');
    ring.style.strokeDasharray = String(RING_C);
    ring.style.strokeDashoffset = String(RING_C * (1 - ratio));
    $('progressCount').textContent = filled + ' of ' + total + ' cells';
    $('mobileProgress').textContent = filled + ' / ' + total + ' cells';
    $('statTime').textContent = formatTime(state.elapsed);
    $('mobileTimer').textContent = formatTime(state.elapsed);
    $('statSlips').textContent = String(state.slips);
    $('statHints').textContent = state.hintsUsed + ' / ' + MAX_HINTS;

    let note;
    if (state.loading) {
      note = 'Preparing your canvas…';
    } else if (!state.ready) {
      note = "The canvas couldn't load.";
    } else if (state.completed) {
      note = 'Canvas complete — beautifully done.';
    } else if (state.fills.size === 0) {
      note = 'Pick a colour to begin.';
    } else {
      const counts = getColorCounts();
      const pal = state.art.palette.find(function (c) { return c.id === state.selected; });
      const rem = counts.rem.get(state.selected) || 0;
      note = rem > 0
        ? 'Painting with ' + (pal ? pal.name : 'colour') + ' — ' + rem + ' of its cells left.'
        : 'That colour is finished — pick another swatch.';
    }
    $('progressNote').textContent = note;
  }

  function updateActiveCard() {
    if (!state) return;
    const pal = state.art.palette.find(function (c) { return c.id === state.selected; }) || state.art.palette[0];
    if (!pal) return;
    const counts = getColorCounts();
    const totalC = counts.total.get(pal.id) || 0;
    const remaining = counts.rem.get(pal.id) || 0;
    const painted = totalC - remaining;

    const chip = $('activeChip');
    chip.textContent = String(pal.id);
    chip.style.setProperty('--active-hex', pal.hex);
    chip.style.setProperty('--active-ink', contrastInk(pal.hex));
    $('activeName').textContent = pal.name;
    $('activeRemaining').textContent = totalC
      ? (remaining === 0 ? 'All painted!' : remaining + (remaining === 1 ? ' cell left' : ' cells left'))
      : '—';
    $('activeBarFill').style.width = totalC ? Math.round((painted / totalC) * 100) + '%' : '0%';
  }

  function updateControlsUI() {
    if (!state) return;
    const hintsLeft = Math.max(0, MAX_HINTS - state.hintsUsed);
    $('topHintCount').textContent = String(hintsLeft);
    $('sideHintCount').textContent = String(hintsLeft);
    $('sideHintLabel').textContent = hintsLeft > 0 ? 'Reveal one cell' : 'No hints left';

    const canUndo = state.ready && !state.completed && state.history.length > 0;
    $('topUndoBtn').disabled = !canUndo;
    $('sideUndoBtn').disabled = !canUndo;

    const canHint = state.ready && !state.completed && hintsLeft > 0;
    $('topHintBtn').disabled = !canHint;
    $('sideHintBtn').disabled = !canHint;

    $('topReplayBtn').hidden = !(state.ready && state.completed);
  }

  function refreshUI() {
    if (!state) return;
    updateMatchState();
    updatePaletteState();
    updateProgressUI();
    updateActiveCard();
    updateControlsUI();
    updateHelper();
  }

  function selectColor(id, opts) {
    if (!state || state.loading) return;
    const pal = state.art.palette.find(function (c) { return c.id === Number(id); });
    if (!pal) return;
    const changed = state.selected !== pal.id;
    state.selected = pal.id;
    if (!opts || !opts.silent) {
      if (changed) playSelect();
      refreshUI();
    } else {
      refreshUI();
    }
    if (state.ready) persist();
  }

  /* ─── Timer ─────────────────────────────────────────────────── */

  function startTimer() {
    if (!state || state.completed) return;
    state.running = true;
  }

  function tickTimer() {
    if (!state || state.loading || state.completed || !state.running) return;
    if (document.hidden) return;
    state.elapsed += 1;
    const t = formatTime(state.elapsed);
    $('statTime').textContent = t;
    $('mobileTimer').textContent = t;
    if (state.elapsed % 3 === 0) persist();
  }

  /* ─── Loading a canvas ──────────────────────────────────────── */

  function resolveStartIndex() {
    let idx = ART.findIndex(function (a) { return a.id === store.current; });
    if (idx < 0) {
      const n = Number(store.current);
      if (Number.isInteger(n) && ART[n]) idx = n;
    }
    if (idx < 0 || !isUnlocked(idx)) idx = 0;
    return idx;
  }

  function loadArtwork(index) {
    if (!ART[index]) return;
    if (!isUnlocked(index)) {
      const prev = ART[index - 1];
      showToast(ART[index].fullTitle + ' is locked — finish ' + (prev ? prev.fullTitle : 'the previous canvas') + ' first.', 'slip');
      return;
    }
    if (state && state.ready) persist();
    clearTimeout(completionTimer);
    completionTimer = null;
    pointer.active = false;
    pointer.id = null;
    pointer.slipped = false;
    pointer.lastIdx = -1;
    pointer.filledAny = false;
    if (state) state.running = false;
    hideAllModals();

    const art = ART[index];
    const rec = getRec(art.id);
    const token = ++loadToken;

    let initialSelected = art.palette[0] ? art.palette[0].id : 1;
    if (rec.selected && art.palette.some(function (c) { return c.id === rec.selected; })) initialSelected = rec.selected;

    state = {
      index: index,
      art: art,
      cells: [],
      labels: [],
      labelLayer: null,
      svg: null,
      paletteMap: new Map(art.palette.map(function (c) { return [c.id, c]; })),
      fills: new Map(),
      history: [],
      elapsed: rec.elapsed,
      slips: rec.slips,
      hintsUsed: rec.hintsUsed,
      selected: initialSelected,
      completed: false,
      running: false,
      ready: false,
      loading: true
    };

    store.current = art.id;
    applyArtMeta(art);
    updateNav();

    const artboard = $('artboard');
    const artboardCard = $('artboardCard');
    artboardCard.classList.remove('complete', 'sheen');
    artboard.classList.remove('complete');
    artboard.innerHTML = '<div class="canvas-loader" id="canvasLoader">' +
      '<span class="loader-mark" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>' +
      '<span>Preparing your canvas…</span></div>';
    $('paletteList').innerHTML = '<div class="palette-skeleton" aria-hidden="true">' + '<span></span>'.repeat(9) + '</div>';
    $('completedPanel').hidden = true;
    $('completedPanel').innerHTML = '';
    $('activeInner').hidden = false;
    $('artboardCard').classList.remove('complete');
    refreshUI();

    (async function () {
      try {
        const results = await Promise.all([
          fetch(art.svg, { cache: 'no-cache' }),
          wait(180)
        ]);
        const res = results[0];
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const svgText = await res.text();
        if (token !== loadToken) return;

        const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
        if (!doc || !doc.documentElement || doc.documentElement.nodeName.toLowerCase() !== 'svg' || doc.querySelector('parsererror')) {
          throw new Error('Invalid canvas');
        }
        const svg = document.importNode(doc.documentElement, true);
        svg.classList.add('art-svg');
        svg.setAttribute('focusable', 'false');
        svg.removeAttribute('width');
        svg.removeAttribute('height');

        const allCells = Array.from(svg.querySelectorAll('.cell'));
        if (!allCells.length) throw new Error('Empty canvas');

        const paletteMap = new Map(art.palette.map(function (c) { return [c.id, c]; }));
        const fills = new Map();
        Object.keys(rec.fills || {}).forEach(function (key) {
          const i = Number(key);
          if (!Number.isInteger(i) || i < 0 || i >= allCells.length || fills.has(i)) return;
          const cid = Number(allCells[i].dataset.c);
          if (!paletteMap.has(cid)) return;
          const stored = Number(rec.fills[key]);
          if (stored && stored !== cid) return;
          fills.set(i, cid);
        });

        const labelsLayer = document.createElementNS(SVG_NS, 'g');
        labelsLayer.setAttribute('class', 'labels-layer');
        labelsLayer.setAttribute('aria-hidden', 'true');
        const labels = [];

        allCells.forEach(function (cell, i) {
          cell.dataset.idx = String(i);
          cell.setAttribute('data-idx', String(i));
          const pos = String(cell.dataset.label || '0 0').trim().split(/\s+/).map(Number);
          const text = document.createElementNS(SVG_NS, 'text');
          text.setAttribute('x', String(Number.isFinite(pos[0]) ? pos[0] : 0));
          text.setAttribute('y', String(Number.isFinite(pos[1]) ? pos[1] : 0));
          const ls = cell.dataset.ls;
          text.setAttribute('class', 'label' + (ls === 's' || ls === 'xs' ? ' ls-' + ls : ''));
          text.textContent = cell.dataset.c || '';
          labelsLayer.appendChild(text);
          labels.push(text);
        });
        svg.appendChild(labelsLayer);

        fills.forEach(function (cid, idx) {
          const cell = allCells[idx];
          const color = paletteMap.get(cid);
          if (!cell || !color) return;
          cell.style.fill = color.hex;
          cell.classList.add('filled');
          if (labels[idx]) labels[idx].classList.add('label-hidden');
        });

        /* Validate / rebuild undo history against persisted fills */
        const history = [];
        const seen = new Set();
        (Array.isArray(rec.history) ? rec.history : []).forEach(function (entry) {
          const i = Number(entry && entry.i);
          const k = entry && entry.k === 'hint' ? 'hint' : 'paint';
          if (!Number.isInteger(i) || !fills.has(i) || seen.has(i)) return;
          seen.add(i);
          history.push({ i: i, k: k });
        });
        fills.forEach(function (cid, i) {
          if (!seen.has(i)) {
            seen.add(i);
            history.push({ i: i, k: 'paint' });
          }
        });

        if (token !== loadToken) return;

        const artboardEl = $('artboard');
        artboardEl.innerHTML = '';
        artboardEl.appendChild(svg);

        state.cells = allCells;
        state.labels = labels;
        state.labelLayer = labelsLayer;
        state.svg = svg;
        state.paletteMap = paletteMap;
        state.fills = fills;
        state.history = history;
        state.elapsed = rec.elapsed;
        state.slips = rec.slips;
        state.hintsUsed = rec.hintsUsed;
        state.loading = false;
        state.ready = true;
        state.completed = fills.size === allCells.length && allCells.length > 0;

        svg.addEventListener('pointerdown', pointerDown);

        renderPalette();

        if (state.completed) {
          state.running = false;
          const rating = computeStars(state.hintsUsed, state.slips);
          $('artboard').classList.add('complete');
          $('artboardCard').classList.add('complete');
          showCompletedPanel(rating);
          refreshUI();
          updateNav();
        } else {
          if (fills.size > 0) state.running = true;
          refreshUI();
          updateNav();
          persist();
        }
      } catch (err) {
        if (token !== loadToken) return;
        showCanvasError(token, art);
      }
    })();
  }

  function showCanvasError(token, art) {
    if (token !== loadToken || !state) return;
    state.loading = false;
    state.ready = false;
    state.cells = [];
    state.fills = new Map();
    state.completed = false;
    const artboard = $('artboard');
    artboard.classList.remove('complete');
    artboard.innerHTML = '<div class="canvas-error">' +
      '<span class="loader-mark" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>' +
      '<strong>We couldn\'t open this canvas</strong>' +
      '<span>Check your connection and try again — your progress on other canvases is safe.</span>' +
      '<button class="btn-primary" type="button" data-retry>Try again</button>' +
      '</div>';
    $('paletteList').innerHTML = '';
    $('completedPanel').hidden = true;
    $('activeInner').hidden = false;
    $('artboardCard').classList.remove('complete');
    refreshUI();
    updateHelper();
  }

  /* ─── Painting ──────────────────────────────────────────────── */

  function pointerDown(e) {
    if (!state || state.loading || state.completed || !state.ready) return;
    if (pointer.active) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const cell = closestCell(e.target);
    if (!cell || !state.svg || !state.svg.contains(cell)) return;
    if (e.cancelable) e.preventDefault();
    pointer.active = true;
    pointer.id = e.pointerId;
    pointer.slipped = false;
    pointer.lastIdx = -1;
    pointer.filledAny = false;
    attemptCell(cell);
  }

  function attemptCell(cell) {
    if (!state || state.completed) return;
    const idx = Number(cell.dataset.idx);
    if (!Number.isInteger(idx) || state.fills.has(idx)) return;
    const cid = Number(cell.dataset.c);
    if (cid === Number(state.selected)) {
      const applied = applyFill(idx, { kind: 'paint' });
      if (applied) {
        pointer.filledAny = true;
        pointer.lastIdx = idx;
      }
    } else if (!pointer.slipped) {
      pointer.slipped = true;
      handleWrong(cell);
    }
  }

  function pointerMove(e) {
    if (!pointer.active) return;
    if (pointer.id != null && e.pointerId !== pointer.id) return;
    if (e.pointerType === 'mouse' && e.buttons === 0) {
      endPointer(e);
      return;
    }
    if (!state || !state.ready || state.completed) return;
    if (e.cancelable) e.preventDefault();
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const cell = closestCell(el);
    if (cell && state.svg && state.svg.contains(cell)) {
      const idx = Number(cell.dataset.idx);
      if (idx !== pointer.lastIdx) attemptCell(cell);
    }
  }

  function endPointer(e) {
    if (!pointer.active) return;
    if (e && pointer.id != null && e.pointerId !== pointer.id) return;
    const didFill = pointer.filledAny;
    pointer.active = false;
    pointer.id = null;
    pointer.slipped = false;
    pointer.lastIdx = -1;
    pointer.filledAny = false;
    if (didFill && state && state.ready && !state.completed) maybeAdvanceColor();
  }

  function applyFill(idx, opts) {
    if (!state || state.loading || state.completed || !state.ready) return false;
    if (!Number.isInteger(idx) || state.fills.has(idx)) return false;
    const cell = state.cells[idx];
    if (!cell) return false;
    const cid = Number(cell.dataset.c);
    const color = state.paletteMap.get(cid);
    if (!color) return false;

    if (!state.running) startTimer();
    state.fills.set(idx, cid);
    cell.style.fill = color.hex;
    cell.classList.remove('match', 'wrong');
    cell.classList.add('filled', 'just-filled');
    setTimeout(function () { cell.classList.remove('just-filled'); }, 340);
    if (state.labels[idx]) state.labels[idx].classList.add('label-hidden');
    state.history.push({ i: idx, k: opts && opts.kind === 'hint' ? 'hint' : 'paint' });

    if (!opts || !opts.noSound) {
      if (opts && opts.kind === 'hint') playHint();
      else playFill(cid);
    }

    if (state.fills.size >= state.cells.length) {
      completeCanvas();
      return true;
    }
    refreshUI();
    persist();
    return true;
  }

  function handleWrong(cell) {
    if (!state || state.completed) return;
    state.slips += 1;
    refreshUI();
    cell.classList.remove('wrong');
    void cell.getBoundingClientRect();
    cell.classList.add('wrong');
    setTimeout(function () { cell.classList.remove('wrong'); }, 440);
    playSlip();
    const sel = state.art.palette.find(function (c) { return c.id === state.selected; });
    const target = state.paletteMap.get(Number(cell.dataset.c));
    showToast('That\'s number ' + cell.dataset.c + ' — you\'re holding ' + (sel ? sel.name : 'another colour') + '.', 'slip', 2100);
    flashHelper('Little slip! Cell ' + cell.dataset.c + ' needs ' + (target ? target.name : 'another colour') + '.', 2200);
    persist();
  }

  function maybeAdvanceColor() {
    if (!state || state.completed || !state.ready) return;
    const counts = getColorCounts();
    if ((counts.rem.get(state.selected) || 0) > 0) return;
    const pal = state.art.palette;
    const currentIdx = pal.findIndex(function (c) { return c.id === state.selected; });
    const prev = pal[currentIdx];
    for (let step = 1; step <= pal.length; step++) {
      const next = pal[(currentIdx + step) % pal.length];
      if (next && (counts.rem.get(next.id) || 0) > 0) {
        selectColor(next.id, { silent: true });
        playSelect();
        showToast((prev ? prev.name : 'Colour') + ' complete — next up: ' + next.name + '.', 'good', 1900);
        return;
      }
    }
  }

  function undoLast() {
    if (!state || state.loading || state.completed || !state.ready) return;
    const entry = state.history.pop();
    if (!entry || !state.fills.has(entry.i)) {
      refreshUI();
      return;
    }
    const colorId = state.fills.get(entry.i);
    state.fills.delete(entry.i);
    const cell = state.cells[entry.i];
    if (cell) {
      cell.style.removeProperty('fill');
      cell.classList.remove('filled', 'just-filled', 'wrong', 'match');
    }
    if (state.labels[entry.i]) state.labels[entry.i].classList.remove('label-hidden');
    if (entry.k === 'hint' && state.hintsUsed > 0) state.hintsUsed -= 1;
    if (colorId) state.selected = colorId;
    playUndo();
    persist();
    refreshUI();
    flashHelper('Last move undone.', 1500);
  }

  function useHint() {
    if (!state || state.loading || state.completed || !state.ready) return;
    const hintsLeft = MAX_HINTS - state.hintsUsed;
    if (hintsLeft <= 0) {
      showToast('No hints left on this canvas.', 'slip');
      return;
    }
    const preferred = [];
    const all = [];
    state.cells.forEach(function (cell, i) {
      if (state.fills.has(i)) return;
      all.push(i);
      if (Number(cell.dataset.c) === Number(state.selected)) preferred.push(i);
    });
    if (!all.length) return;
    const pool = preferred.length ? preferred : all;
    const idx = pool[Math.floor(Math.random() * pool.length)];
    state.hintsUsed += 1;
    const colorId = Number(state.cells[idx].dataset.c);
    const color = state.paletteMap.get(colorId);
    const finished = applyFill(idx, { kind: 'hint' });
    if (!finished) {
      persist();
      refreshUI();
      maybeAdvanceColor();
      flashHelper('A little sparkle revealed a ' + (color ? color.name : 'colour') + ' cell.', 2100);
      updateActiveCard();
      updateControlsUI();
    }
  }

  /* ─── Completion ────────────────────────────────────────────── */

  function computeStars(hintsUsed, slips) {
    if (hintsUsed === 0 && slips <= 3) return 3;
    if (hintsUsed <= 1 && slips <= 10) return 2;
    return 1;
  }

  function starIcons(rating, extraClass) {
    let html = '';
    for (let i = 1; i <= 3; i++) {
      html += '<svg class="icon star ' + (extraClass || '') + (i <= rating ? ' on' : '') + '" aria-hidden="true"><use href="#i-star"/></svg>';
    }
    return html;
  }

  function starCaption(rating) {
    if (rating === 3) return 'Flawless focus — no hints and three slips or fewer.';
    if (rating === 2) return 'Lovely work — at most one hint and ten slips or fewer.';
    return 'Canvas complete — every finished picture earns its star.';
  }

  function showCompletedPanel(rating) {
    const art = state.art;
    const hasNext = state.index < ART.length - 1;
    const panel = $('completedPanel');
    $('activeInner').hidden = true;
    panel.hidden = false;
    panel.innerHTML = '<div class="completed-inner">' +
      '<span class="panel-kicker">Canvas complete</span>' +
      '<h2>' + escapeHtml(art.fullTitle) + '</h2>' +
      '<div class="star-rating small" role="img" aria-label="' + rating + ' out of 3 stars">' + starIcons(rating) + '</div>' +
      '<p class="completed-note">' + state.cells.length + ' cells · ' + formatTime(state.elapsed) + ' · ' + state.slips + (state.slips === 1 ? ' slip' : ' slips') + '</p>' +
      '<div class="completed-actions">' +
      '<button class="btn-primary" type="button" data-completed-action="next">' +
      '<span>' + (hasNext ? 'Next canvas' : 'Open collection') + '</span>' +
      (hasNext ? '<svg class="icon" aria-hidden="true"><use href="#i-arrow"/></svg>' : '') +
      '</button>' +
      '<button class="btn-ghost" type="button" data-completed-action="replay">' +
      '<svg class="icon" aria-hidden="true"><use href="#i-replay"/></svg><span>Paint again</span>' +
      '</button>' +
      '</div></div>';
  }

  function completeCanvas() {
    if (!state || state.completed) return;
    if (state.fills.size < state.cells.length) return;
    state.completed = true;
    state.running = false;
    state.cells.forEach(function (cell) { cell.classList.remove('match', 'wrong', 'just-filled'); });

    const rating = computeStars(state.hintsUsed, state.slips);
    const rec = getRec(state.art.id);
    if (rating > rec.bestStars) rec.bestStars = rating;
    if (!rec.bestTime || state.elapsed < rec.bestTime) rec.bestTime = state.elapsed;

    const artboard = $('artboard');
    const card = $('artboardCard');
    artboard.classList.add('complete');
    card.classList.add('complete');
    card.classList.remove('sheen');
    void card.offsetWidth;
    card.classList.add('sheen');
    setTimeout(function () { card.classList.remove('sheen'); }, 1300);

    showCompletedPanel(rating);
    playComplete();
    spawnConfetti();
    persist();
    updateNav();
    refreshUI();

    const finishedIndex = state.index;
    clearTimeout(completionTimer);
    completionTimer = setTimeout(function () {
      if (!state || state.index !== finishedIndex || !state.completed) return;
      populateCompleteModal(rating);
      showModal('completeModal');
    }, 950);
  }

  function populateCompleteModal(rating) {
    const art = state.art;
    const hasNext = state.index < ART.length - 1;
    $('completeKicker').textContent = 'Canvas ' + art.number + ' complete';
    $('completeTitle').innerHTML = escapeHtml(art.titleLead) + ' <em>' + escapeHtml(art.titleAccent) + '</em>';
    const slipsPhrase = state.slips === 0 ? 'no slips' : state.slips + (state.slips === 1 ? ' slip' : ' slips');
    const hintsPhrase = state.hintsUsed === 0
      ? 'no hints'
      : state.hintsUsed + (state.hintsUsed === 1 ? ' hint' : ' hints');
    $('completeDesc').textContent = 'You brought ' + art.fullTitle + ' to life in ' + formatTime(state.elapsed) +
      ' with ' + slipsPhrase + ' and ' + hintsPhrase + '.';
    const starsEl = $('completeStars');
    starsEl.innerHTML = starIcons(rating, 'big');
    starsEl.setAttribute('aria-label', rating + ' out of 3 stars');
    $('completeStarCaption').textContent = starCaption(rating);
    $('completeTime').textContent = formatTime(state.elapsed);
    $('completeSlips').textContent = String(state.slips);
    $('completeHints').textContent = String(state.hintsUsed);

    const primary = $('completePrimary');
    if (hasNext) {
      primary.innerHTML = 'Next canvas <svg class="icon" aria-hidden="true"><use href="#i-arrow"/></svg>';
      primary.dataset.next = String(state.index + 1);
    } else {
      primary.innerHTML = 'Open the collection';
      delete primary.dataset.next;
    }

    const frame = $('completeArtFrame');
    frame.innerHTML = '';
    if (state.svg) {
      const clone = state.svg.cloneNode(true);
      clone.classList.add('complete-preview');
      clone.querySelectorAll('.match, .wrong, .just-filled').forEach(function (el) {
        el.classList.remove('match', 'wrong', 'just-filled');
      });
      const labels = clone.querySelector('.labels-layer');
      if (labels) labels.remove();
      frame.appendChild(clone);
    }
  }

  function spawnConfetti() {
    const layer = $('celebration');
    if (!layer || !state) return;
    clearTimeout(confettiTimer);
    layer.innerHTML = '';
    const palette = state.art.palette.map(function (c) { return c.hex; }).concat(['#f8d9a4', '#fff4e2', '#e65a76']);
    const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) return;
    for (let i = 0; i < 46; i++) {
      const bit = document.createElement('span');
      bit.className = 'confetti';
      bit.style.setProperty('--x', (Math.random() * 100).toFixed(2) + 'vw');
      bit.style.setProperty('--w', (6 + Math.random() * 7).toFixed(1) + 'px');
      bit.style.setProperty('--h', (10 + Math.random() * 9).toFixed(1) + 'px');
      bit.style.setProperty('--c', palette[i % palette.length]);
      bit.style.setProperty('--r', Math.random() > 0.5 ? '50%' : '2px');
      bit.style.setProperty('--dur', (2.1 + Math.random() * 1.5).toFixed(2) + 's');
      bit.style.setProperty('--delay', (Math.random() * 0.55).toFixed(2) + 's');
      bit.style.setProperty('--dx', (Math.random() * 200 - 100).toFixed(0) + 'px');
      bit.style.setProperty('--rot', (Math.random() * 900 - 450).toFixed(0) + 'deg');
      layer.appendChild(bit);
    }
    confettiTimer = setTimeout(function () { layer.innerHTML = ''; }, 4300);
  }

  function replayCanvas() {
    if (!state || state.loading || !state.ready) return;
    clearTimeout(completionTimer);
    completionTimer = null;
    hideModal('completeModal');

    state.fills.clear();
    state.history = [];
    state.elapsed = 0;
    state.slips = 0;
    state.hintsUsed = 0;
    state.completed = false;
    state.running = false;

    state.cells.forEach(function (cell, i) {
      cell.style.removeProperty('fill');
      cell.classList.remove('filled', 'just-filled', 'match', 'wrong');
      if (state.labels[i]) state.labels[i].classList.remove('label-hidden');
    });
    if (state.labelLayer) state.labelLayer.classList.remove('label-hidden');
    $('artboard').classList.remove('complete');
    $('artboardCard').classList.remove('complete', 'sheen');
    $('completedPanel').hidden = true;
    $('completedPanel').innerHTML = '';
    $('activeInner').hidden = false;
    state.selected = state.art.palette[0] ? state.art.palette[0].id : state.selected;

    persist();
    refreshUI();
    updateNav();
    playSelect();
    showToast('Fresh canvas ready — take two.', 'good');
  }

  /* ─── Collection / gallery ──────────────────────────────────── */

  function getSvgText(art) {
    if (!templateCache.has(art.id)) {
      const promise = fetch(art.svg, { cache: 'force-cache' }).then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.text();
      }).catch(function (err) {
        templateCache.delete(art.id);
        throw err;
      });
      templateCache.set(art.id, promise);
    }
    return templateCache.get(art.id);
  }

  function makePreviewSvg(text, art, fills) {
    const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
    if (!doc || !doc.documentElement || doc.documentElement.nodeName.toLowerCase() !== 'svg' || doc.querySelector('parsererror')) {
      throw new Error('Invalid preview');
    }
    const svg = document.importNode(doc.documentElement, true);
    svg.classList.add('art-svg', 'art-preview');
    svg.removeAttribute('width');
    svg.removeAttribute('height');
    svg.removeAttribute('role');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const palette = new Map(art.palette.map(function (c) { return [c.id, c]; }));
    if (fills) {
      Array.from(svg.querySelectorAll('.cell')).forEach(function (cell, i) {
        const stored = Number(fills[i]);
        if (!stored) return;
        const cid = Number(cell.dataset.c);
        const color = palette.get(cid);
        if (!color || stored !== cid) return;
        cell.style.fill = color.hex;
        cell.classList.add('filled');
      });
    }
    return svg;
  }

  function countSavedFills(art, rec) {
    if (!rec || !rec.fills) return 0;
    const ids = new Set(art.palette.map(function (c) { return c.id; }));
    let count = 0;
    Object.keys(rec.fills).forEach(function (key) {
      if (ids.has(Number(rec.fills[key]))) count += 1;
    });
    return Math.min(count, art.cells);
  }

  async function renderGallery() {
    const grid = $('galleryGrid');
    if (!grid) return;
    const token = ++galleryToken;
    grid.innerHTML = '<div class="gallery-loading">Gathering your canvases…</div>';

    const texts = await Promise.all(ART.map(function (art) {
      return getSvgText(art).catch(function () { return null; });
    }));
    if (token !== galleryToken) return;

    const mastered = ART.filter(function (a) { return getRec(a.id).bestStars > 0; }).length;
    const tally = $('galleryTally');
    if (tally) tally.innerHTML = '<strong>' + mastered + '</strong><span>of ' + ART.length + '<br>mastered</span>';
    const lead = $('galleryLead');
    if (lead) {
      lead.textContent = mastered === ART.length
        ? 'Every canvas is finished. Revisit a favourite whenever the mood strikes.'
        : mastered === 0
          ? 'Three original canvases, three moods. Finish one to unlock the next.'
          : 'Beautiful progress. Keep painting to unlock every canvas in the collection.';
    }

    grid.innerHTML = '';
    ART.forEach(function (art, i) {
      const rec = getRec(art.id);
      const unlocked = isUnlocked(i);
      const locked = !unlocked;
      const filledCount = unlocked ? countSavedFills(art, rec) : 0;
      const complete = unlocked && filledCount >= art.cells;
      const stars = rec.bestStars || 0;
      const pct = art.cells ? Math.round((filledCount / art.cells) * 100) : 0;
      const stateLabel = locked ? 'Locked' : complete ? 'Mastered' : filledCount > 0 ? pct + '%' : 'New';
      const cta = locked
        ? 'Finish ' + (ART[i - 1] ? ART[i - 1].navName : 'previous') + ' first'
        : complete ? 'Paint again' : filledCount > 0 ? 'Keep painting' : 'Start painting';

      const item = document.createElement('article');
      item.className = 'gallery-item' +
        (locked ? ' locked' : '') +
        (complete ? ' mastered' : '') +
        (state && state.index === i ? ' current' : '');

      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'gallery-open';
      openBtn.dataset.galleryIndex = String(i);
      openBtn.dataset.locked = locked ? 'true' : 'false';
      if (locked) openBtn.setAttribute('aria-disabled', 'true');
      openBtn.setAttribute('aria-label', locked ? art.fullTitle + ' — locked' : art.fullTitle + ' — ' + cta);

      const preview = document.createElement('div');
      preview.className = 'gallery-preview';
      if (texts[i]) {
        try {
          preview.appendChild(makePreviewSvg(texts[i], art, unlocked ? rec.fills : null));
        } catch (err) { /* preview is optional */ }
      }
      if (locked) {
        preview.insertAdjacentHTML('beforeend',
          '<span class="gallery-lock"><span><svg class="icon" aria-hidden="true"><use href="#i-lock"/></svg></span></span>');
      }
      preview.insertAdjacentHTML('beforeend',
        '<span class="gallery-badge">' + escapeHtml(art.number) + '</span>' +
        '<span class="gallery-state">' + stateLabel + '</span>');

      const info = document.createElement('div');
      info.className = 'gallery-info';
      const starsHtml = locked
        ? '<span class="gallery-stars" aria-hidden="true"></span>'
        : '<div class="gallery-stars" role="img" aria-label="' + stars + ' out of 3 stars">' + starIcons(stars) + '</div>';
      info.innerHTML =
        '<span class="gallery-no">Canvas ' + escapeHtml(art.number) + ' · ' + escapeHtml(art.kicker) + '</span>' +
        '<h3 class="gallery-title">' + escapeHtml(art.fullTitle) + '</h3>' +
        '<span class="gallery-meta">' + art.cells + ' cells · ' + escapeHtml(art.estimated) + '</span>' +
        starsHtml +
        '<span class="gallery-cta"><span>' + escapeHtml(cta) + '</span>' +
        (locked ? '' : '<svg class="icon" aria-hidden="true"><use href="#i-arrow"/></svg>') +
        '</span>';

      openBtn.appendChild(preview);
      openBtn.appendChild(info);
      item.appendChild(openBtn);
      grid.appendChild(item);
    });
  }

  function openGallery() {
    showModal('galleryModal');
    renderGallery();
  }

  function openHelp() {
    showModal('helpModal');
  }

  /* ─── Static events ─────────────────────────────────────────── */

  function trapFocus(e, modal) {
    if (!modal) return;
    const focusables = Array.from(modal.querySelectorAll('button:not(:disabled), [href], [tabindex]:not([tabindex="-1"])'))
      .filter(function (el) { return el.getClientRects().length > 0; });
    if (!focusables.length) { e.preventDefault(); return; }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (e.shiftKey) {
      if (active === first || !modal.contains(active)) {
        e.preventDefault();
        last.focus();
      }
    } else if (active === last || !modal.contains(active)) {
      e.preventDefault();
      first.focus();
    }
  }

  function bindEvents() {
    document.addEventListener('click', function (e) {
      const closeEl = e.target.closest('[data-close-modal]');
      if (closeEl) {
        const modal = closeEl.closest('.modal');
        if (modal) hideModal(modal.id);
        return;
      }
      const actionEl = e.target.closest('[data-action]');
      if (actionEl) {
        const action = actionEl.dataset.action;
        if (action === 'gallery') openGallery();
        else if (action === 'help') openHelp();
        else if (action === 'sound') toggleSound();
        else if (action === 'undo') undoLast();
        else if (action === 'hint') useHint();
        else if (action === 'replay') replayCanvas();
        return;
      }
      const completedEl = e.target.closest('[data-completed-action]');
      if (completedEl) {
        if (completedEl.dataset.completedAction === 'next') {
          if (state && state.index < ART.length - 1) loadArtwork(state.index + 1);
          else openGallery();
        } else if (completedEl.dataset.completedAction === 'replay') {
          replayCanvas();
        }
        return;
      }
      const navEl = e.target.closest('[data-level]');
      if (navEl) {
        const i = Number(navEl.dataset.level);
        if (!isUnlocked(i)) {
          showToast(ART[i].fullTitle + ' is locked — finish ' + (ART[i - 1] ? ART[i - 1].fullTitle : 'the previous canvas') + ' first.', 'slip');
        } else if (!state || state.index !== i || state.loading) {
          loadArtwork(i);
        }
        return;
      }
      const retryEl = e.target.closest('[data-retry]');
      if (retryEl) {
        if (state) loadArtwork(state.index);
      }
    });

    const palette = $('paletteList');
    if (palette) {
      palette.addEventListener('click', function (e) {
        const btn = e.target.closest('.swatch');
        if (!btn || !state || state.loading) return;
        selectColor(Number(btn.dataset.color));
      });
    }

    const grid = $('galleryGrid');
    if (grid) {
      grid.addEventListener('click', function (e) {
        const btn = e.target.closest('[data-gallery-index]');
        if (!btn) return;
        const i = Number(btn.dataset.galleryIndex);
        if (!Number.isInteger(i) || !ART[i]) return;
        if (!isUnlocked(i)) {
          showToast(ART[i].fullTitle + ' is locked — finish ' + (ART[i - 1] ? ART[i - 1].fullTitle : 'the previous canvas') + ' first.', 'slip');
          return;
        }
        hideModal('galleryModal');
        loadArtwork(i);
      });
    }

    const completePrimary = $('completePrimary');
    if (completePrimary) {
      completePrimary.addEventListener('click', function () {
        if (!state) return;
        const next = state.index + 1;
        hideModal('completeModal');
        if (next < ART.length) loadArtwork(next);
        else openGallery();
      });
    }

    const completeCollection = $('completeCollection');
    if (completeCollection) {
      completeCollection.addEventListener('click', function () {
        hideModal('completeModal');
        openGallery();
      });
    }

    const artboard = $('artboard');
    if (artboard) {
      artboard.addEventListener('dragstart', function (e) { e.preventDefault(); });
      artboard.addEventListener('contextmenu', function (e) {
        if (state && state.ready && !state.completed) e.preventDefault();
      });
    }

    window.addEventListener('pointermove', pointerMove, { passive: false });
    window.addEventListener('pointerup', endPointer);
    window.addEventListener('pointercancel', endPointer);
    window.addEventListener('blur', function () {
      pointer.active = false;
      pointer.id = null;
      pointer.slipped = false;
      pointer.lastIdx = -1;
      pointer.filledAny = false;
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        if (openModalId) {
          e.preventDefault();
          hideModal(openModalId);
        }
        return;
      }
      if (openModalId) {
        if (e.key === 'Tab') trapFocus(e, $(openModalId));
        return;
      }
      if (!state) return;
      if (e.ctrlKey || e.metaKey || e.altKey) {
        if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'z') {
          e.preventDefault();
          undoLast();
        }
        return;
      }
      if (/^[1-9]$/.test(e.key)) {
        const pal = state.art.palette[Number(e.key) - 1];
        if (pal) {
          e.preventDefault();
          selectColor(pal.id);
        }
        return;
      }
      const key = e.key.toLowerCase();
      if (key === 'z') {
        e.preventDefault();
        undoLast();
      } else if (key === 'h') {
        e.preventDefault();
        useHint();
      } else if (key === 'g') {
        e.preventDefault();
        openGallery();
      } else if (e.key === '?') {
        e.preventDefault();
        openHelp();
      }
    });

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) persist();
    });
    window.addEventListener('beforeunload', function () { persist(); });
  }

  function init() {
    updateSoundBtn();
    buildNav();
    updateNav();
    bindEvents();
    const startIdx = resolveStartIndex();
    loadArtwork(startIdx);
    setInterval(tickTimer, 1000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
