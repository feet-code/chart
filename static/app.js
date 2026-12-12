'use strict';
(() => {
const LC = window.LightweightCharts;
const $ = (s) => document.querySelector(s);
const DAY = 86400;
const HISTORY_START = '2026-06-01';
const IV_SECONDS = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '1d': DAY };

/* ---------- storage (works even where localStorage is blocked) ---------- */
const store = {
  get(k, fallback) { try { const v = localStorage.getItem('newschart.' + k); return v ? JSON.parse(v) : fallback; } catch { return fallback; } },
  set(k, v) { try { localStorage.setItem('newschart.' + k, JSON.stringify(v)); } catch { /* preview */ } },
};

/* ---------- Eastern time ---------- */
const etParts = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});
const offsetCache = new Map();
function etOffset(utc) { // seconds to add to UTC to get Eastern wall time
  const key = Math.floor(utc / 3600);
  let off = offsetCache.get(key);
  if (off === undefined) {
    const p = Object.fromEntries(etParts.formatToParts(new Date(key * 3600000)).map((x) => [x.type, x.value]));
    off = Date.UTC(+p.year, p.month - 1, +p.day, +p.hour, +p.minute) / 1000 - key * 3600;
    offsetCache.set(key, off);
  }
  return off;
}
const wall = (utc) => utc + etOffset(utc);                    // "chart time"
const etDate = (utc) => new Date(wall(utc) * 1000).toISOString().slice(0, 10);
const etMinutes = (utc) => Math.floor((wall(utc) % DAY) / 60);
function fromEt(date, time) {
  const naive = Date.parse(`${date}T${time || '00:00'}:00Z`) / 1000;
  return naive - etOffset(naive + 5 * 3600);
}
const addDays = (date, n) => new Date(Date.parse(date + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const today = () => etDate(Date.now() / 1000);
const isWeekend = (d) => [0, 6].includes(new Date(d + 'T00:00:00Z').getUTCDay());
const fmtDate = (d, opts = { month: 'short', day: 'numeric', year: 'numeric' }) =>
  new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', ...opts });
const fmtClock = (utc) => new Date(wall(utc) * 1000).toISOString().slice(11, 16);
const fmtStamp = (utc, daily) => daily ? fmtDate(etDate(utc)) : `${fmtDate(etDate(utc), { month: 'short', day: 'numeric' })}, ${fmtClock(utc)}`;
const signed = (n, d = 2) => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n).toFixed(d);
const money = (n) => n.toFixed(2);

/* ---------- simulated prices (clearly labelled in the UI) ---------- */
const sim = (() => {
  const BASE = { TSLA: 380, SPCX: 150, NVDA: 180 };
  function rng(seed) {
    let h = 1779033703;
    for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 3432918353) | 0;
    return () => { h = Math.imul(h ^ (h >>> 16), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); return ((h ^= h >>> 16) >>> 0) / 4294967296; };
  }
  const normal = (r) => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());
  const dailyCache = new Map();
  function closes(symbol) {
    if (!dailyCache.has(symbol)) {
      const r = rng(symbol), map = new Map();
      let price = BASE[symbol] || 100;
      for (let d = symbol === 'SPCX' ? '2026-06-12' : HISTORY_START; d <= today(); d = addDays(d, 1)) {
        if (isWeekend(d)) continue;
        const prev = price;
        price = Math.max(5, price * Math.exp(normal(r) * 0.022 + Math.log((BASE[symbol] || 100) / price) * 0.03));
        map.set(d, [prev, price]);
      }
      dailyCache.set(symbol, map);
    }
    return dailyCache.get(symbol);
  }
  function minutes(symbol, date) {
    const pair = closes(symbol).get(date);
    if (!pair) return [];
    const r = rng(symbol + date), [prev, close] = pair, n = 960, start = fromEt(date, '04:00');
    const walk = [0];
    for (let i = 1; i <= n; i++) {
      const regular = i > 330 && i <= 720;
      walk.push(walk[i - 1] + normal(r) * (regular ? 0.0011 : 0.0005));
    }
    const out = [];
    let last = prev;
    for (let i = 1; i <= n; i++) {
      const c = prev * Math.exp(walk[i] - walk[n] * i / n + Math.log(close / prev) * i / n);
      const wiggle = last * 0.0006;
      const regular = i > 330 && i <= 720;
      out.push([start + (i - 1) * 60, last, Math.max(last, c) + r() * wiggle, Math.min(last, c) - r() * wiggle, c,
        Math.round((regular ? 150000 : 8000) * (0.3 + r()))]);
      last = c;
    }
    const cutoff = Date.now() / 1000;
    return out.filter((b) => b[0] < cutoff);
  }
  return {
    bars(symbol, tf, start, end) {
      const out = [];
      for (let d = start; d <= end && d <= today(); d = addDays(d, 1)) {
        const m = minutes(symbol, d);
        if (!m.length) continue;
        if (tf === '1m') { out.push(...m); continue; }
        const reg = m.filter((b) => etMinutes(b[0]) >= 570 && etMinutes(b[0]) < 960);
        if (reg.length) out.push([fromEt(d, '00:00'), reg[0][1], Math.max(...reg.map((b) => b[2])),
          Math.min(...reg.map((b) => b[3])), reg.at(-1)[4], reg.reduce((s, b) => s + b[5], 0)]);
      }
      return out;
    },
  };
})();

/* ---------- state ---------- */
const state = {
  symbol: store.get('symbol', 'NVDA'),
  symbols: store.get('symbols', ['TSLA', 'SPCX', 'NVDA']),
  interval: store.get('interval', '1m'),
  style: store.get('style', 'candles'),
  extended: store.get('extended', true),
  mode: 'pan',
  news: [],
  selected: null,       // headline id
  focusDate: null,
  measure: null,        // {a: utc, b: utc}
  server: false,
  source: 'sim',        // 'alpaca' | 'yahoo' | 'sim'
};
const cache = new Map();  // symbol -> {m: Map(date -> bars), d: bars|null, dPromise}
let view = [];            // bars currently on the chart: {t,o,h,l,c,v}
let loaded = null;        // {symbol, from, to} for intraday
let requestId = 0;
let extending = false;

const symbolCache = (s) => {
  if (!cache.has(s)) cache.set(s, { m: new Map(), d: null, dPromise: null });
  return cache.get(s);
};

/* ---------- data ---------- */
async function fetchBars(symbol, tf, start, end) {
  if (state.source === 'sim') return { bars: sim.bars(symbol, tf, start, end), notes: [] };
  const res = await fetch(`/api/bars?${new URLSearchParams({ symbol, tf, start, end })}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `The server returned ${res.status}.`);
  state.source = data.source;
  return data;
}
function daily(symbol) {
  const c = symbolCache(symbol);
  if (!c.dPromise) {
    c.dPromise = fetchBars(symbol, '1d', HISTORY_START, today()).then((r) => (c.d = r.bars));
    c.dPromise.catch(() => { c.dPromise = null; });
  }
  return c.dPromise;
}
async function ensureIntraday(symbol, from, to) {
  if (to > today()) to = today();
  const c = symbolCache(symbol);
  const missing = [];
  for (let d = from; d <= to; d = addDays(d, 1)) if (!c.m.has(d)) missing.push(d);
  if (!missing.length) return;
  const lo = missing[0], hi = missing.at(-1);
  const res = await fetchBars(symbol, '1m', lo, hi);
  const byDay = new Map();
  for (const b of res.bars) {
    const d = etDate(b[0]);
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d).push(b);
  }
  for (let d = lo; d <= hi; d = addDays(d, 1)) {
    const bars = byDay.get(d) || [];
    if (d < today() || bars.length) c.m.set(d, bars); // today is refetched while it is still trading
  }
}
function buildView() {
  const c = symbolCache(state.symbol);
  if (state.interval === '1d') return (c.d || []).map(([t, o, h, l, cl, v]) => ({ t: fromEt(etDate(t), '00:00'), o, h, l, c: cl, v }));
  const step = IV_SECONDS[state.interval];
  const out = [];
  for (let d = loaded.from; d <= loaded.to; d = addDays(d, 1)) {
    let cur = null;
    for (const [t, o, h, l, cl, v] of c.m.get(d) || []) {
      const mins = etMinutes(t);
      if (!state.extended && (mins < 570 || mins >= 960)) continue;
      // Bucket from the start of each session (pre 4:00, regular 9:30, after 16:00) so a bar never
      // straddles two sessions. Anchoring everything to 9:30 put the first pre-market hour at 3:30 and
      // folded 16:00-16:29 after-hours trades into the 15:30 regular-session bar.
      const sessionStart = mins < 240 ? 0 : mins < 570 ? 240 : mins < 960 ? 570 : mins < 1200 ? 960 : 1200;
      const bucket = t - ((mins - sessionStart) * 60) % step;
      if (cur && cur.t === bucket) {
        cur.h = Math.max(cur.h, h); cur.l = Math.min(cur.l, l); cur.c = cl; cur.v += v;
      } else out.push((cur = { t: bucket, o, h, l, c: cl, v }));
    }
  }
  return out;
}

/* ---------- chart ---------- */
const css = getComputedStyle(document.documentElement);
const color = (n) => css.getPropertyValue(n).trim();
const chart = LC.createChart($('#chart'), {
  autoSize: true,
  layout: { background: { color: color('--bg') }, textColor: color('--muted'), fontFamily: 'IBM Plex Sans, system-ui, sans-serif', fontSize: 12 },
  grid: { vertLines: { color: '#212939' }, horzLines: { color: '#212939' } },
  crosshair: { mode: LC.CrosshairMode.Normal },
  rightPriceScale: { borderColor: color('--line'), scaleMargins: { top: 0.12, bottom: 0.18 } },
  timeScale: { borderColor: color('--line'), timeVisible: true, secondsVisible: false, minBarSpacing: 0.2 },
});
const volume = chart.addHistogramSeries({ priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false });
chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.85, bottom: 0 } });
const candles = chart.addCandlestickSeries({ upColor: color('--up'), downColor: color('--down'), wickUpColor: color('--up'), wickDownColor: color('--down'), borderVisible: false });
const line = chart.addLineSeries({ color: color('--ink'), lineWidth: 2 });
// Solid bands behind pre-market and after-hours bars.
let offRuns = [];
const bands = {
  draw(target) {
    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      const ts = chart.timeScale();
      const zero = ts.logicalToCoordinate(0), one = ts.logicalToCoordinate(1);
      if (zero == null || one == null) return;
      const step = one - zero;
      context.fillStyle = 'rgba(142,154,176,.07)';
      for (const [i, j] of offRuns) context.fillRect(zero + (i - .5) * step, 0, (j - i + 1) * step, mediaSize.height);
    });
  },
};
volume.attachPrimitive({ paneViews: () => [{ zOrder: () => 'bottom', renderer: () => bands }] });
let prevCloseLine = null;
const series = () => (state.style === 'candles' ? candles : line);

function paint() {
  view = buildView();
  const data = view.map((b) => ({ ...b, time: wall(b.t) }));
  candles.setData(data.map((b) => ({ time: b.time, open: b.o, high: b.h, low: b.l, close: b.c })));
  line.setData(data.map((b) => ({ time: b.time, value: b.c })));
  candles.applyOptions({ visible: state.style === 'candles' });
  line.applyOptions({ visible: state.style === 'line' });
  volume.setData(data.map((b) => ({ time: b.time, value: b.v, color: b.c >= b.o ? 'rgba(53,181,138,.35)' : 'rgba(228,101,95,.35)' })));
  offRuns = [];
  if (state.interval !== '1d') {
    view.forEach((b, k) => {
      const m = etMinutes(b.t);
      if (m >= 570 && m < 960) return;
      const run = offRuns.at(-1);
      if (run && run[1] === k - 1) run[1] = k; else offRuns.push([k, k]);
    });
  }
  chart.applyOptions({ timeScale: { timeVisible: state.interval !== '1d' } });
  paintMarkers();
  paintPrevClose();
  legend();
  $('#watermark').hidden = state.source !== 'sim';
}

/* First bar at or after a moment (bars are sorted). */
function indexAt(utc) {
  let lo = 0, hi = view.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (view[mid].t < utc) lo = mid + 1; else hi = mid; }
  return Math.min(lo, view.length - 1);
}
/* The bar that contains a moment. */
function indexOf(utc) {
  let i = indexAt(utc);
  if (i > 0 && view[i].t > utc) i--;
  return i;
}
function newsMoment(n) {
  if (state.interval === '1d') return fromEt(n.date, '00:00');
  return fromEt(n.date, n.time || (n.when === 'after' ? '16:00' : n.when === 'pre' && state.extended ? '04:00' : '09:30'));
}
function newsBarIndex(n) {
  if (!view.length) return -1;
  const t = newsMoment(n);
  if (state.interval === '1d') { const i = indexAt(t); return etDate(view[i].t) === n.date ? i : -1; }
  if (n.date < etDate(view[0].t) || n.date > etDate(view.at(-1).t)) return -1;
  let i = n.time ? indexOf(t) : indexAt(t);
  if (etDate(view[i].t) !== n.date) i = indexAt(t);
  return etDate(view[i].t) === n.date ? i : -1;
}
function paintMarkers() {
  const markers = [];
  for (const n of state.news) {
    if (!n.tickers.includes(state.symbol)) continue;
    const i = newsBarIndex(n);
    if (i >= 0) markers.push({ time: wall(view[i].t), position: 'aboveBar', shape: 'circle', color: color('--news') });
  }
  markers.sort((a, b) => a.time - b.time);
  candles.setMarkers(markers);
  line.setMarkers(markers);
}
function prevClose(date) {
  const d = symbolCache(state.symbol).d || [];
  let found = null;
  for (const b of d) { if (etDate(b[0]) >= date) break; found = b[4]; }
  return found;
}
function paintPrevClose() {
  for (const s of [candles, line]) if (prevCloseLine?.s === s) s.removePriceLine(prevCloseLine.pl);
  prevCloseLine = null;
  if (state.interval === '1d' || !state.focusDate) return;
  const p = prevClose(state.focusDate);
  if (p == null) return;
  const s = series();
  prevCloseLine = { s, pl: s.createPriceLine({ price: p, color: color('--muted'), lineStyle: LC.LineStyle.Dotted, lineWidth: 1, axisLabelVisible: true, title: 'Prior close' }) };
}
function legend(index) {
  const el = $('#legend');
  const r = index == null ? chart.timeScale().getVisibleLogicalRange() : null;
  const i = index ?? Math.max(0, Math.min(view.length - 1, r ? Math.floor(r.to) : view.length - 1));
  const b = view[i];
  el.replaceChildren();
  const add = (label, value, cls) => {
    const s = document.createElement('span');
    if (label) s.append(label + ' ');
    const v = document.createElement('b');
    v.textContent = value;
    if (cls) v.className = cls;
    s.append(v);
    el.append(s);
  };
  const name = document.createElement('strong');
  name.textContent = state.symbol;
  el.append(name);
  if (!b) return;
  const daily_ = state.interval === '1d';
  add('', fmtStamp(b.t, daily_) + (daily_ ? '' : ' ET'));
  if (state.style === 'candles') { add('O', money(b.o)); add('H', money(b.h)); add('L', money(b.l)); add('C', money(b.c)); }
  else add('Price', money(b.c));
  const p = prevClose(etDate(b.t));
  if (p) add('vs prior close', `${signed(b.c - p)} (${signed((b.c / p - 1) * 100)}%)`, b.c >= p ? 'up' : 'down');
  add('Vol', Intl.NumberFormat('en-US', { notation: 'compact' }).format(b.v));
}
chart.subscribeCrosshairMove((p) => legend(p.logical != null && view[p.logical] ? p.logical : undefined));

/* ---------- navigation ---------- */
function frame(date, time) {
  if (!view.length) return;
  let from, to;
  if (state.interval === '1d') {
    const i = indexAt(fromEt(date, '00:00'));
    from = i - 45; to = i + 45;
  } else {
    const first = indexAt(fromEt(date, '00:00'));
    if (time && time >= '16:00') {
      // After-close news: show that session and the reaction in the next one.
      let next = addDays(date, 1);
      const probe = view[indexAt(fromEt(next, '00:00'))];
      if (probe && etDate(probe.t) > date) next = etDate(probe.t);
      from = indexAt(fromEt(date, '09:30')); to = indexAt(fromEt(next, '16:00'));
    } else {
      from = first; to = indexAt(fromEt(date, '23:59'));
      if (etDate(view[to].t) !== date) to = Math.max(from, to - 1);
    }
  }
  chart.timeScale().setVisibleLogicalRange({ from: from - 2, to: to + 2 });
  for (const s of [candles, line]) s.priceScale().applyOptions({ autoScale: true });
}

/* Load what is needed for a date, draw it and frame it. */
async function show(date, time = '') {
  const id = ++requestId;
  const symbol = state.symbol;
  if (date > today()) date = today();
  if (date < HISTORY_START) date = HISTORY_START;
  state.focusDate = date;
  $('#goto-date').value = date;
  $('#goto-time').value = time;
  setEmpty(null);
  try {
    await daily(symbol);
    let intradayRange = null;
    if (state.interval !== '1d') {
      const from = addDays(date, -5), to = addDays(date, 5) > today() ? today() : addDays(date, 5);
      await ensureIntraday(symbol, from, to);
      intradayRange = { symbol, from, to };
    }
    if (id !== requestId) return;
    loaded = intradayRange;
    paint();
    const has = state.interval === '1d' ? view.some((b) => etDate(b.t) === date)
      : (symbolCache(symbol).m.get(date) || []).length > 0;
    frame(date, time);
    if (!has) explainEmpty(symbol, date);
  } catch (err) {
    if (id !== requestId) return;
    view = []; candles.setData([]); line.setData([]); volume.setData([]); offRuns = []; legend();
    setEmpty(`Prices could not be loaded. ${err.message}`, [['Try again', () => show(date, time)], ['Price data settings', openKeys]]);
  }
  banner();
  drawTimeline();
}
function explainEmpty(symbol, date) {
  const d = symbolCache(symbol).d || [];
  const near = (dir) => (dir > 0 ? d.find((b) => etDate(b[0]) > date) : [...d].reverse().find((b) => etDate(b[0]) < date));
  if (state.source === 'yahoo' && date < addDays(today(), -28) && d.some((b) => etDate(b[0]) === date)) {
    setEmpty(`Without a key, 1-minute prices only go back 30 days, so ${fmtDate(date)} isn't available. Add a free Alpaca key, or look at daily bars.`,
      [['Add a key', openKeys], ['Show daily bars', () => setInterval_('1d')]]);
    return;
  }
  const actions = [];
  const before = near(-1), after = near(1);
  if (before) actions.push([`Go to ${fmtDate(etDate(before[0]), { month: 'short', day: 'numeric' })}`, () => show(etDate(before[0]))]);
  if (after) actions.push([`Go to ${fmtDate(etDate(after[0]), { month: 'short', day: 'numeric' })}`, () => show(etDate(after[0]))]);
  setEmpty(`No ${symbol} prices for ${fmtDate(date)}. The market may have been closed, or the stock was not trading yet.`, actions);
}
function setEmpty(message, actions = []) {
  const el = $('#empty');
  el.hidden = !message;
  el.replaceChildren();
  if (!message) return;
  const p = document.createElement('p');
  p.textContent = message;
  const row = document.createElement('div');
  row.className = 'group';
  for (const [label, fn] of actions) {
    const b = document.createElement('button');
    b.textContent = label; b.onclick = fn; row.append(b);
  }
  el.append(p, row);
}

/* Load more days as you scroll toward either end. */
async function extend() {
  const r = chart.timeScale().getVisibleLogicalRange();
  if (!r || extending || !loaded || state.interval === '1d' || !view.length || loaded.symbol !== state.symbol) return;
  const older = r.from < 50 && loaded.from > HISTORY_START;
  const newer = r.to > view.length - 50 && loaded.to < today();
  if (!older && !newer) return;
  extending = true;
  const id = requestId, symbol = state.symbol, current = loaded;
  try {
    const from = older ? addDays(current.from, -7) : current.from;
    let to = newer ? addDays(current.to, 7) : current.to;
    if (to > today()) to = today();
    await ensureIntraday(symbol, from, to);
    if (id === requestId) {
      // Read the position before redrawing, then move it by however many bars were added on the left.
      const range = chart.timeScale().getVisibleLogicalRange();
      const anchor = view[0].t;
      loaded = { symbol, from, to };
      paint();
      const shift = indexAt(anchor);
      if (range) chart.timeScale().setVisibleLogicalRange({ from: range.from + shift, to: range.to + shift });
    }
  } catch { /* keep what is on screen */ }
  extending = false;
}
let extendTimer = 0;
chart.timeScale().subscribeVisibleLogicalRangeChange(() => {
  drawTimeline();
  legend();
  // Wait until the chart has applied its new position before deciding whether more days are needed.
  clearTimeout(extendTimer);
  extendTimer = setTimeout(extend, 80);
});

/* ---------- headlines ---------- */
const sortedNews = () => [...state.news].sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')));
function filteredNews() {
  const q = $('#search').value.trim().toLowerCase();
  const only = $('#only-ticker').checked;
  return sortedNews().filter((n) => (!only || n.tickers.includes(state.symbol)) &&
    (!q || `${n.title} ${n.tickers.join(' ')} ${n.date}`.toLowerCase().includes(q)));
}
const whenLabel = (n) => ({ pre: 'before the open', after: 'after the close' }[n.when] || (n.time ? `${n.time} ET` : ''));
function renderNews() {
  const list = $('#news-list');
  list.replaceChildren();
  let month = '';
  for (const n of filteredNews().reverse()) {
    const m = fmtDate(n.date, { month: 'long', year: 'numeric' });
    if (m !== month) {
      const h = document.createElement('li');
      h.className = 'month'; h.textContent = m; list.append(h); month = m;
    }
    const li = document.createElement('li');
    li.className = 'item' + (n.id === state.selected ? ' selected' : '');
    li.dataset.id = n.id;
    const jump = document.createElement('button');
    jump.className = 'jump';
    const title = document.createElement('span');
    title.className = 'title'; title.textContent = n.title;
    const meta = document.createElement('span');
    meta.className = 'meta';
    for (const [text, cls] of [[fmtDate(n.date, { weekday: 'short', month: 'short', day: 'numeric' })], [whenLabel(n)], [n.tickers.join(', '), 'tags']]) {
      if (!text) continue;
      const s = document.createElement('span'); s.textContent = text; if (cls) s.className = cls; meta.append(s);
    }
    jump.append(title, meta);
    jump.onclick = () => selectNews(n.id);
    const edit = document.createElement('button');
    edit.className = 'edit'; edit.textContent = '✎'; edit.title = 'Edit headline'; edit.setAttribute('aria-label', 'Edit headline: ' + n.title);
    edit.onclick = () => openNews(n);
    li.append(jump, edit);
    if (n.id === state.selected && /^https?:\/\//i.test(n.url || '')) {
      const a = document.createElement('a');
      a.href = n.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = 'Read the source';
      li.append(a);
    }
    list.append(li);
  }
  if (!list.children.length) {
    const li = document.createElement('li');
    li.className = 'news-none'; li.textContent = 'No headlines match. Clear the search or add one.';
    list.append(li);
  }
}
function selectNews(id) {
  const n = state.news.find((x) => x.id === id);
  if (!n) return;
  state.selected = id;
  state.measure = null;
  if (!n.tickers.includes(state.symbol)) setSymbol(n.tickers[0], false);
  renderNews();
  document.querySelector(`.item[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest' });
  show(n.date, n.time || (n.when === 'after' ? '16:00' : ''));
}
function stepNews(dir) {
  const list = filteredNews().filter((n) => n.tickers.includes(state.symbol) || !state.selected);
  const i = list.findIndex((n) => n.id === state.selected);
  const next = i < 0 ? (dir > 0 ? list[0] : list.at(-1)) : list[i + dir];
  if (next) selectNews(next.id);
}
async function saveNews() {
  store.set('news', state.news);
  if (state.server) {
    const res = await fetch('/api/news', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(state.news) }).catch(() => null);
    if (!res?.ok) alert('The headline list could not be saved to news.json. Check that server.py is still running.');
  }
}
function validNews(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((n) => n && typeof n.title === 'string' && /^\d{4}-\d\d-\d\d$/.test(n.date) && !Number.isNaN(Date.parse(n.date)) && Array.isArray(n.tickers) && n.tickers.length)
    .map((n) => ({
      id: String(n.id || crypto.randomUUID?.() || Math.random().toString(36).slice(2)),
      date: n.date, time: /^\d\d:\d\d$/.test(n.time) ? n.time : '',
      when: ['pre', 'after'].includes(n.when) ? n.when : 'day',
      tickers: n.tickers.map((t) => String(t).toUpperCase()), title: n.title, url: typeof n.url === 'string' ? n.url : '', approx: n.approx === true,
    }));
}
let editing = null;
function openNews(n) {
  editing = n || null;
  const f = $('#news-form').elements;
  $('#news-form-title').textContent = n ? 'Edit headline' : 'Add headline';
  // A new headline is prefilled with the end of the measurement, or the date on screen.
  const at = !n && state.measure ? state.measure.b : null;
  f.title.value = n?.title || '';
  f.tickers.value = (n?.tickers || [state.symbol]).join(', ');
  f.date.value = n?.date || (at ? etDate(at) : state.focusDate || today());
  f.time.value = n?.time || (at && state.interval !== '1d' ? fmtClock(at) : '');
  f.url.value = n?.url || '';
  $('#delete-news').hidden = !n;
  $('#news-dialog').showModal();
}
$('#news-form').onsubmit = (e) => {
  const f = e.target.elements;
  const tickers = [...new Set(f.tickers.value.toUpperCase().split(/[\s,]+/).filter((t) => /^[A-Z][A-Z0-9.\-]{0,9}$/.test(t)))];
  if (!tickers.length) { e.preventDefault(); f.tickers.setCustomValidity('Enter a symbol such as TSLA.'); f.tickers.reportValidity(); f.tickers.setCustomValidity(''); return; }
  const time = f.time.value;
  const same = editing && editing.time === time;
  const item = {
    id: editing?.id || 'u' + Date.now().toString(36), title: f.title.value.trim(), tickers, date: f.date.value, time,
    when: same ? editing.when : !time ? 'day' : time < '09:30' ? 'pre' : time >= '16:00' ? 'after' : 'day',
    url: f.url.value.trim(), approx: Boolean(same && editing.approx),
  };
  state.news = state.news.filter((n) => n.id !== item.id).concat(item);
  tickers.forEach(addSymbol);
  saveNews(); renderNews(); selectNews(item.id);
};
$('#delete-news').onclick = () => {
  if (!editing || !confirm(`Delete "${editing.title}"?`)) return;
  state.news = state.news.filter((n) => n.id !== editing.id);
  if (state.selected === editing.id) state.selected = null;
  $('#news-dialog').close();
  saveNews(); renderNews(); paintMarkers(); drawTimeline();
};
$('#add-news').onclick = () => openNews(null);
$('#search').oninput = renderNews;
$('#only-ticker').onchange = renderNews;
$('#export').onclick = () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(sortedNews(), null, 1)], { type: 'application/json' }));
  a.download = 'headlines.json'; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
$('#import').onclick = () => $('#import-file').click();
$('#import-file').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  let items = [];
  try { items = validNews(JSON.parse(await file.text())); } catch { /* handled below */ }
  if (!items.length) return alert('No headlines found. Each entry needs a title, a date (YYYY-MM-DD) and a tickers list.');
  const byId = new Map(state.news.map((n) => [n.id, n]));
  items.forEach((n) => { byId.set(n.id, n); n.tickers.forEach(addSymbol); });
  state.news = [...byId.values()];
  saveNews(); renderNews(); paintMarkers(); drawTimeline();
};

/* ---------- measuring ---------- */
const wrap = $('#wrap');
let shiftHeld = false, dragging = false;
const measuringNow = () => state.mode === 'measure' || shiftHeld;
function syncMode() {
  wrap.classList.toggle('measuring', measuringNow());
  // Touch drags must not scroll the chart while measuring.
  chart.applyOptions({ handleScroll: { pressedMouseMove: !measuringNow(), horzTouchDrag: !measuringNow(), vertTouchDrag: false, mouseWheel: true } });
  document.querySelectorAll('[data-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === state.mode)));
}
function timeAtX(clientX) {
  const x = clientX - $('#chart').getBoundingClientRect().left;
  const logical = chart.timeScale().coordinateToLogical(x);
  if (logical == null || !view.length) return null;
  return view[Math.max(0, Math.min(view.length - 1, Math.round(logical)))].t;
}
function inPlot(x, y) {
  const r = $('#chart').getBoundingClientRect();
  return x >= r.left && x <= r.left + chart.timeScale().width() && y >= r.top && y <= r.bottom - chart.timeScale().height();
}
wrap.addEventListener('pointerdown', (e) => {
  if (e.target.closest('#empty') || e.button !== 0) return;
  if (e.shiftKey !== shiftHeld) { shiftHeld = e.shiftKey; syncMode(); }
  if (!measuringNow()) { state.measure = null; return; }
  if (!inPlot(e.clientX, e.clientY)) return;
  const t = timeAtX(e.clientX);
  if (t == null) return;
  dragging = true;
  state.measure = { a: t, b: t };
  e.preventDefault();
}, true);
// The chart library listens for mouse and touch events, so stop those from reaching it while measuring.
for (const type of ['mousedown', 'touchstart']) {
  wrap.addEventListener(type, (e) => {
    const p = e.touches ? e.touches[0] : e;
    if (measuringNow() && !e.target.closest('#empty') && inPlot(p.clientX, p.clientY)) { e.stopPropagation(); if (e.cancelable) e.preventDefault(); }
  }, { capture: true, passive: false });
}
window.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  const t = timeAtX(e.clientX);
  if (t != null) state.measure.b = t;
});
window.addEventListener('pointerup', () => {
  if (!dragging) return;
  dragging = false;
  if (state.measure.a === state.measure.b) state.measure = null;
});
window.addEventListener('pointercancel', () => { dragging = false; });

function span(a, b, bars) {
  if (state.interval === '1d') return `${bars} trading day${bars === 1 ? '' : 's'}`;
  let s = Math.abs(b - a);
  const d = Math.floor(s / DAY); s -= d * DAY;
  const h = Math.floor(s / 3600); const m = Math.floor((s - h * 3600) / 60);
  return [d && `${d}d`, h && `${h}h`, (m || (!d && !h)) && `${m}m`].filter(Boolean).join(' ');
}

/* Positions the headline line and the measurement every frame so they follow scroll, zoom and price drag. */
function drawOverlay() {
  requestAnimationFrame(drawOverlay);
  const ts = chart.timeScale();
  const w = ts.width(), h = $('#chart').clientHeight - ts.height();
  const ov = $('#overlay');
  ov.style.width = w + 'px'; ov.style.height = h + 'px';

  const nl = $('#news-line');
  const n = state.news.find((x) => x.id === state.selected);
  let nx = null;
  if (n && n.tickers.includes(state.symbol)) {
    const i = newsBarIndex(n);
    if (i >= 0) nx = ts.logicalToCoordinate(i);
  }
  nl.hidden = nx == null || nx < 0 || nx > w;
  if (!nl.hidden) {
    nl.style.left = nx + 'px';
    nl.classList.toggle('flip', nx > w - 260);
    const text = n.title + (state.interval === '1d' ? '' : !n.time ? ' (exact time not recorded)' : n.approx ? ' (time approximate)' : '');
    if (nl.firstElementChild.textContent !== text) nl.firstElementChild.textContent = text;
  }

  const box = $('#m-box'), svg = $('#m-svg'), tip = $('#m-tip');
  const m = state.measure;
  if (!m || !view.length) { box.hidden = tip.hidden = true; svg.setAttribute('hidden', ''); return; }
  // Always read the earlier point as the start, whichever way you dragged.
  const i = indexOf(Math.min(m.a, m.b)), j = indexOf(Math.max(m.a, m.b));
  const A = view[i], B = view[j];
  const x1 = ts.logicalToCoordinate(i), x2 = ts.logicalToCoordinate(j);
  const y1 = series().priceToCoordinate(A.c), y2 = series().priceToCoordinate(B.c);
  if (x1 == null || x2 == null || y1 == null || y2 == null) return;
  box.hidden = tip.hidden = false; svg.removeAttribute('hidden');
  box.style.left = x1 + 'px'; box.style.width = Math.max(0, x2 - x1) + 'px';
  for (const [k, v] of [['x1', x1], ['y1', y1], ['x2', x2], ['y2', y2]]) $('#m-line').setAttribute(k, v);
  $('#m-a').setAttribute('cx', x1); $('#m-a').setAttribute('cy', y1);
  $('#m-b').setAttribute('cx', x2); $('#m-b').setAttribute('cy', y2);

  const diff = B.c - A.c, pct = (diff / A.c) * 100;
  let hi = -Infinity, lo = Infinity;
  for (let k = i; k <= j; k++) { hi = Math.max(hi, view[k].h); lo = Math.min(lo, view[k].l); }
  const daily_ = state.interval === '1d';
  const key = [A.t, B.t, A.c, B.c, hi, lo].join();
  if (tip.dataset.key !== key) {
    tip.dataset.key = key;
    const rows = [
      ['big ' + (diff >= 0 ? 'up' : 'down'), `${signed(diff)}  (${signed(pct)}%)`],
      ['', `${money(A.c)} to ${money(B.c)}`],
      ['sub', `${fmtStamp(A.t, daily_)} to ${fmtStamp(B.t, daily_)}`],
      ['sub', `${span(A.t, B.t, j - i)}, high ${money(hi)}, low ${money(lo)}`],
    ];
    tip.replaceChildren(...rows.map(([cls, text]) => { const d = document.createElement('div'); d.className = cls; d.textContent = text; return d; }));
  }
  const tw = tip.offsetWidth, th = tip.offsetHeight;
  let left = Math.max(x1, x2) + 12;
  if (left + tw > w) left = Math.min(x1, x2) - tw - 12;
  tip.style.left = Math.max(4, Math.min(w - tw - 4, left)) + 'px';
  tip.style.top = Math.max(36, Math.min(h - th - 4, y2 - th / 2)) + 'px';
}

/* ---------- full-history strip ---------- */
const tl = $('#timeline');
let tlDays = [];
function drawTimeline() {
  const dpr = window.devicePixelRatio || 1, W = tl.clientWidth, H = tl.clientHeight;
  if (!W) return;
  if (tl.width !== Math.round(W * dpr)) { tl.width = Math.round(W * dpr); tl.height = Math.round(H * dpr); }
  const g = tl.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  const d = symbolCache(state.symbol).d || [];
  tlDays = d.map((b) => ({ date: etDate(b[0]), c: b[4] }));
  if (tlDays.length < 2) return;
  const x = (i) => 8 + (i / (tlDays.length - 1)) * (W - 16);
  const min = Math.min(...tlDays.map((p) => p.c)), max = Math.max(...tlDays.map((p) => p.c));
  const y = (v) => 24 + (1 - (v - min) / (max - min || 1)) * (H - 46);

  // The window currently on the chart.
  const r = chart.timeScale().getVisibleLogicalRange();
  if (r && view.length) {
    const clamp = (k) => view[Math.max(0, Math.min(view.length - 1, Math.round(k)))];
    const a = tlDays.findIndex((p) => p.date >= etDate(clamp(r.from).t));
    let b = tlDays.findIndex((p) => p.date >= etDate(clamp(r.to).t));
    if (b < 0) b = tlDays.length - 1;
    if (a >= 0) {
      const left = x(a) - 3, width = Math.max(8, x(b) - x(a) + 6);
      g.fillStyle = 'rgba(110,168,254,.18)'; g.fillRect(left, 4, width, H - 20);
      g.strokeStyle = color('--measure'); g.strokeRect(left + .5, 4.5, width, H - 21);
    }
  }
  g.beginPath();
  tlDays.forEach((p, i) => (i ? g.lineTo(x(i), y(p.c)) : g.moveTo(x(i), y(p.c))));
  g.strokeStyle = color('--muted'); g.lineWidth = 1.2; g.stroke();

  g.fillStyle = color('--muted'); g.font = '11px IBM Plex Sans, system-ui, sans-serif';
  let month = '', lastX = -99;
  tlDays.forEach((p, i) => {
    const m = p.date.slice(0, 7);
    if (m !== month) {
      month = m;
      if (x(i) - lastX > 34 && x(i) < W - 24) { g.fillText(fmtDate(p.date, { month: 'short' }), x(i), H - 4); lastX = x(i); }
    }
  });
  for (const n of state.news) {
    if (!n.tickers.includes(state.symbol)) continue;
    const i = tlDays.findIndex((p) => p.date >= n.date);
    if (i < 0) continue;
    const sel = n.id === state.selected;
    g.beginPath(); g.arc(x(i), 12, sel ? 5.5 : 3.5, 0, 7);
    g.fillStyle = color('--news'); g.fill();
    g.beginPath(); g.moveTo(x(i), 16); g.lineTo(x(i), y(tlDays[i].c)); g.strokeStyle = sel ? color('--news') : 'rgba(240,189,79,.35)'; g.stroke();
  }
}
function timelineAt(e) {
  const rect = tl.getBoundingClientRect();
  const px = e.clientX - rect.left, W = rect.width;
  const i = Math.max(0, Math.min(tlDays.length - 1, Math.round(((px - 8) / (W - 16)) * (tlDays.length - 1))));
  let hit = null;
  if (e.clientY - rect.top < 24) {
    let best = 8;
    for (const n of state.news) {
      if (!n.tickers.includes(state.symbol)) continue;
      const k = tlDays.findIndex((p) => p.date >= n.date);
      const dist = Math.abs(8 + (k / (tlDays.length - 1)) * (W - 16) - px);
      if (k >= 0 && dist < best) { best = dist; hit = n; }
    }
  }
  return { date: tlDays[i]?.date, hit, px };
}
let tlDrag = false, tlTimer = 0;
tl.addEventListener('pointerdown', (e) => {
  if (!tlDays.length) return;
  const { date, hit } = timelineAt(e);
  if (hit) return selectNews(hit.id);
  tlDrag = true; tl.setPointerCapture(e.pointerId);
  state.selected = null; state.measure = null; renderNews(); show(date);
});
tl.addEventListener('pointermove', (e) => {
  if (!tlDays.length) return;
  const { date, hit, px } = timelineAt(e);
  const tip = $('#timeline-tip');
  tip.hidden = false;
  tip.textContent = hit ? `${fmtDate(hit.date)}: ${hit.title}` : fmtDate(date);
  tip.style.left = Math.max(4, Math.min(tl.clientWidth - tip.offsetWidth - 4, px - tip.offsetWidth / 2)) + 'px';
  if (tlDrag && date !== state.focusDate) { clearTimeout(tlTimer); tlTimer = setTimeout(() => show(date), 60); }
});
tl.addEventListener('pointerup', () => { tlDrag = false; });
tl.addEventListener('pointerleave', () => { $('#timeline-tip').hidden = true; });
tl.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); stepDay(e.key === 'ArrowLeft' ? -1 : 1); }
});
new ResizeObserver(drawTimeline).observe(tl);

/* ---------- controls ---------- */
function press(attr, value) {
  document.querySelectorAll(`[data-${attr}]`).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset[attr] === value)));
}
function renderTickers() {
  $('#tickers').replaceChildren(...state.symbols.map((s) => {
    const b = document.createElement('button');
    b.textContent = s; b.setAttribute('aria-pressed', String(s === state.symbol));
    b.onclick = () => { setSymbol(s, true); };
    return b;
  }));
}
function addSymbol(s) {
  if (!state.symbols.includes(s)) { state.symbols.push(s); store.set('symbols', state.symbols); renderTickers(); }
}
/* The moment in the middle of the screen, so switching symbol or interval keeps your place. */
function centre() {
  const r = chart.timeScale().getVisibleLogicalRange();
  if (!r || !view.length) return null;
  return view[Math.max(0, Math.min(view.length - 1, Math.round((r.from + r.to) / 2)))].t;
}
function setSymbol(s, reload) {
  if (s === state.symbol) return;
  const date = state.focusDate;
  addSymbol(s);
  state.symbol = s; state.measure = null; store.set('symbol', s);
  view = []; loaded = null;
  renderTickers();
  if (reload) { renderNews(); show(date || today()); }
}
function setInterval_(iv) {
  const was = state.interval;
  const t = centre();
  state.interval = iv; store.set('interval', iv); press('iv', iv);
  const selected = state.news.find((n) => n.id === state.selected);
  // Coming from daily bars there is no meaningful time of day, so keep the chosen date.
  const date = was === '1d' || iv === '1d' || !t ? state.focusDate : etDate(t);
  const time = selected && selected.date === date ? selected.time || (selected.when === 'after' ? '16:00' : '') : '';
  show(date || today(), time);
}
function setStyle(s) {
  state.style = s; store.set('style', s); press('style', s);
  paint();
}
function setMode(m) { state.mode = m; syncMode(); }
function stepDay(dir) {
  const d = (symbolCache(state.symbol).d || []).map((b) => etDate(b[0]));
  const cur = state.focusDate;
  const next = dir > 0 ? d.find((x) => x > cur) : [...d].reverse().find((x) => x < cur);
  if (next) { state.selected = null; state.measure = null; renderNews(); show(next); }
}
document.querySelectorAll('[data-iv]').forEach((b) => { b.onclick = () => setInterval_(b.dataset.iv); });
document.querySelectorAll('[data-style]').forEach((b) => { b.onclick = () => setStyle(b.dataset.style); });
document.querySelectorAll('[data-mode]').forEach((b) => { b.onclick = () => setMode(b.dataset.mode); });
$('#extended').onchange = (e) => {
  state.extended = e.target.checked; store.set('extended', state.extended);
  show(state.focusDate || today());
};
$('#prev-day').onclick = () => stepDay(-1);
$('#next-day').onclick = () => stepDay(1);
$('#goto').onsubmit = async (e) => {
  e.preventDefault();
  const date = $('#goto-date').value, time = $('#goto-time').value;
  if (!date) return;
  state.selected = null; state.measure = null; renderNews();
  await show(date, time);
  if (time && state.interval !== '1d' && view.length) {
    // Centre on the requested minute with about an hour either side.
    const i = indexOf(fromEt(date, time)), half = Math.max(12, 3600 / IV_SECONDS[state.interval]);
    chart.timeScale().setVisibleLogicalRange({ from: i - half, to: i + half });
  }
};
$('#add-ticker').onsubmit = (e) => {
  e.preventDefault();
  const s = $('#ticker-input').value.trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9.\-]{0,9}$/.test(s)) return;
  $('#ticker-input').value = '';
  setSymbol(s, true);
};
document.addEventListener('keydown', (e) => {
  if (e.key === 'Shift' && !shiftHeld) { shiftHeld = true; syncMode(); }
  if (e.target.closest('input, dialog') || e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key.toLowerCase();
  const ivs = ['1m', '5m', '15m', '1h', '1d'];
  if (k === 'm') setMode('measure');
  else if (k === 'v') setMode('pan');
  else if (k === 'c') setStyle('candles');
  else if (k === 'l') setStyle('line');
  else if (ivs[+k - 1]) setInterval_(ivs[+k - 1]);
  else if (k === '[') stepNews(-1);
  else if (k === ']') stepNews(1);
  else if (k === 'escape') state.measure = null;
  else if (k === 'arrowleft' || k === 'arrowright') {
    const r = chart.timeScale().getVisibleLogicalRange();
    if (!r) return;
    const step = (r.to - r.from) * 0.15 * (k === 'arrowleft' ? -1 : 1);
    chart.timeScale().setVisibleLogicalRange({ from: r.from + step, to: r.to + step });
  } else return;
  e.preventDefault();
});
document.addEventListener('keyup', (e) => { if (e.key === 'Shift') { shiftHeld = false; syncMode(); } });
window.addEventListener('blur', () => { shiftHeld = false; syncMode(); });

/* ---------- price source ---------- */
function banner() {
  const el = $('#banner');
  const label = { alpaca: 'Prices: Alpaca', yahoo: 'Prices: Yahoo, last 30 days', sim: 'Prices: simulated' }[state.source];
  $('#source-btn').textContent = label;
  $('#watermark').hidden = state.source !== 'sim';
  el.hidden = state.source !== 'sim';
  if (state.source === 'sim') {
    el.textContent = state.server ? 'These prices are made up for trying the controls. They do not reflect the headlines.'
      : 'Preview mode: these prices are made up and do not reflect the headlines. Run server.py to load real ones.';
    if (state.server) {
      const b = document.createElement('button');
      b.textContent = 'Use real prices';
      b.onclick = () => location.reload();
      el.append(b);
    }
  }
}
function openKeys() {
  $('#key-error').textContent = '';
  $('#key-status').textContent = !state.server ? 'You are viewing a preview without the local server, so only simulated prices are available.'
    : state.source === 'alpaca' ? 'Using your Alpaca key. Recent prices are delayed by 15 minutes.'
    : state.source === 'yahoo' ? 'No key saved, so prices come from Yahoo (unofficial, 1-minute bars for the last 30 days).'
    : 'Showing simulated prices.';
  $('#key-save').disabled = !state.server;
  $('#simulate').hidden = state.source === 'sim';
  $('#key-dialog').showModal();
}
$('#source-btn').onclick = openKeys;
$('#simulate').onclick = () => {
  state.source = 'sim'; cache.clear(); loaded = null;
  $('#key-dialog').close();
  show(state.focusDate || today());
};
$('#key-form').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target.elements;
  $('#key-error').textContent = '';
  $('#key-save').disabled = true;
  const res = await fetch('/api/keys', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: f.id.value, secret: f.secret.value }) }).catch(() => null);
  const data = await res?.json().catch(() => null);
  $('#key-save').disabled = false;
  if (!res?.ok) { $('#key-error').textContent = data?.error || 'The local server did not respond.'; return; }
  f.secret.value = '';
  state.source = 'alpaca'; cache.clear(); loaded = null;
  $('#key-dialog').close();
  show(state.focusDate || today());
};
document.querySelectorAll('[data-close]').forEach((b) => { b.onclick = () => b.closest('dialog').close(); });

/* ---------- start ---------- */
async function start() {
  try {
    const res = await fetch('/api/status');
    if (res.ok) { state.server = true; state.source = (await res.json()).source; }
  } catch { /* opened as a file or preview */ }
  let news = window.NEWS_SEED;
  if (state.server) news = await fetch('news.json').then((r) => r.json()).catch(() => []);
  else news = store.get('news', news);
  state.news = validNews(news || []);
  state.news.forEach((n) => n.tickers.forEach(addSymbol));
  if (!state.symbols.includes(state.symbol)) state.symbol = state.symbols[0];
  renderTickers();
  press('iv', state.interval); press('style', state.style);
  $('#extended').checked = state.extended;
  $('#goto-date').max = today(); $('#goto-date').min = HISTORY_START;
  syncMode();
  renderNews();
  drawOverlay();
  const mine = sortedNews().filter((n) => n.tickers.includes(state.symbol));
  const latest = (state.source !== 'yahoo' && mine.find((n) => /resigns/i.test(n.title))) || mine.at(-1) || sortedNews().at(-1);
  if (latest) selectNews(latest.id); else show(today());
  banner();
}
window.__newschart = { state, chart, view: () => view, series };
start();
})();
