/* Gold Replay: bar replay + manual backtesting on free Dukascopy XAUUSD data. */
(() => {
  'use strict';
  const kc = window.klinecharts;
  const $ = (s) => document.querySelector(s);

  const TF = { '1m': 1, '5m': 5, '15m': 15, '30m': 30, '1h': 60, '4h': 240, '1D': 1440 };
  const MIN = 60000;

  // ---------- State (saved to state/state.json through the local server) ----------
  const DEFAULT_SETTINGS = {
    tf: '5m', tz: 'Asia/Kathmandu', spread: 0.3, sl: 8, tp: 16,
    balStart: 5000, riskPct: 1, // practice account: lot size = risk % of balance / stop distance
    speed: 5, stepMode: 'candle', vol: true, ema: false, magnet: false, hide: false,
    panel: true, cursorTime: null, startInput: null,
    ob: true, obLen: 7, obShow: 2, obMode: 'live', fibExt: true,
    liq: true, liqLen: 10, liqShow: 3, keyLv: true,
    fvg: true, fvgMin: 1.5, fvgShow: 4,
    customTags: [],
    bos: true, bosLen: 5, bosShow: 4,
    sess: true, bias: true, htfC: true, htfTf: '1h', biasTfs: ['15m', '1h', '4h', '1D'],
    range: true, rangeLen: 20, rangeK: 3, rangeShow: 5,
    htfOb: true, htfObTfs: ['1h', '4h'], htfObShow: 1, // higher-timeframe order blocks on the chart
    news: true, newsImpact: 'High', newsCur: 'USD', // economic news lines (see news.js)
    strategyPreset: null, // indicator on/off flags saved with "Save current as My strategy"
  };
  let state = { drawings: {}, trades: [], settings: { ...DEFAULT_SETTINGS } };
  // Practice accounts are shared with the terminal page (/terminal.html). Trades placed
  // there carry src: 'terminal' and live in the terminal's own replay, so this page
  // never opens, closes or rolls them back; they still count in the account balance.
  const GA = window.GRAccounts;
  let accounts = null;
  const acctNow = () => GA.active(accounts);
  const own = (t) => t.src !== 'terminal';

  // ---------- Saving (local SQLite database through the local server) ----------
  // Only what changed is sent: new/edited drawings and trades, plus explicit deletions,
  // so two browser windows never wipe each other's work. Every other window picks up
  // the changes within a few seconds (see syncFromServer).
  let saveTimer = null;
  let serverRev = 0;
  let saving = false, saveAgain = false;
  let synced = { drawings: new Map(), trades: new Map() }; // id -> JSON last known on the server
  const PER_WINDOW = ['tf', 'cursorTime', 'startInput', 'speed', 'stepMode', 'panel'];

  function snapshot(st) {
    return {
      drawings: new Map(Object.entries(st.drawings).map(([id, d]) => [id, JSON.stringify(d)])),
      trades: new Map(st.trades.map((t) => [String(t.id), JSON.stringify(t)])),
    };
  }
  function save() {
    $('#saveStatus').textContent = 'Saving…';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 400);
  }
  async function flush() {
    saveTimer = null;
    if (saving) { saveAgain = true; return; }
    saving = true;
    const now = snapshot(state);
    const body = { drawings: {}, trades: [], settings: state.settings, deleted: { drawings: [], trades: [] } };
    for (const [id, str] of now.drawings) if (synced.drawings.get(id) !== str) body.drawings[id] = state.drawings[id];
    for (const id of synced.drawings.keys()) if (!now.drawings.has(id)) body.deleted.drawings.push(id);
    for (const t of state.trades) if (synced.trades.get(String(t.id)) !== now.trades.get(String(t.id))) body.trades.push(t);
    for (const id of synced.trades.keys()) if (!now.trades.has(id)) body.deleted.trades.push(Number(id));
    try { localStorage.setItem('goldReplayBackup', JSON.stringify(state)); } catch {}
    try {
      const r = await fetch('/api/state', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!r.ok) throw new Error(String(r.status));
      const { rev } = await r.json();
      const missed = rev !== serverRev + 1; // another window saved in between
      synced = now;
      serverRev = rev;
      $('#saveStatus').textContent = 'Saved';
      if (missed) syncFromServer(true);
    } catch {
      $('#saveStatus').textContent = 'Save failed (server off?)';
    } finally {
      saving = false;
      if (saveAgain) { saveAgain = false; flush(); }
    }
  }

  async function loadState() {
    let s = null;
    try { s = await (await fetch('/api/state', { cache: 'no-store' })).json(); } catch {}
    if (s && s.rev != null) {
      serverRev = s.rev;
      synced = snapshot({ drawings: s.drawings || {}, trades: s.trades || [] });
      // Nothing in the database yet but this browser has an older copy: upload it.
      if (!Object.keys(s.drawings || {}).length && !(s.trades || []).length && !Object.keys(s.settings || {}).length) {
        try {
          const local = JSON.parse(localStorage.getItem('goldReplayBackup') || 'null');
          if (local) s = { ...local, rev: s.rev };
        } catch {}
      }
    } else {
      try { s = JSON.parse(localStorage.getItem('goldReplayBackup') || 'null'); } catch {}
    }
    if (s) {
      state.drawings = s.drawings || {};
      state.trades = s.trades || [];
      state.settings = { ...DEFAULT_SETTINGS, ...(s.settings || {}) };
    }
    const e = GA.ensure(s && s.accounts, state.settings.balStart);
    accounts = e.accounts;
    if (e.created) GA.save(accounts).catch(() => {});
  }

  // Pick up changes made in another browser window (or on the review page).
  let syncing = false;
  async function syncFromServer(force) {
    if (syncing || saving || saveTimer) return;
    syncing = true;
    try {
      if (!force) {
        const { rev } = await (await fetch('/api/rev', { cache: 'no-store' })).json();
        if (rev <= serverRev) return;
      }
      const s = await (await fetch('/api/state', { cache: 'no-store' })).json();
      if (saving || saveTimer) return; // a local edit happened meanwhile; next save will re-check
      const keep = Object.fromEntries(PER_WINDOW.map((k) => [k, state.settings[k]]));
      state.drawings = s.drawings || {};
      state.trades = s.trades || [];
      state.settings = { ...DEFAULT_SETTINGS, ...(s.settings || {}), ...keep };
      accounts = GA.ensure(s.accounts, state.settings.balStart).accounts;
      synced = snapshot(state);
      serverRev = s.rev;
      onRemoteChange();
    } catch {
      // server unreachable: try again on the next tick
    } finally {
      syncing = false;
    }
  }

  // ---------- Toast ----------
  let toastTimer = null;
  function toast(msg, ms = 2600) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), ms);
  }

  // ---------- Time zone helpers ----------
  function tzOffset(ms, tz) {
    const f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - ms;
  }
  // "2026-12-03T00:00" read as wall-clock time in tz -> UTC ms
  function zonedToUtc(str, tz) {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(str);
    if (!m) return NaN;
    const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
    let t = guess - tzOffset(guess, tz);
    t = guess - tzOffset(t, tz);
    return t;
  }
  function utcToInput(ms, tz) {
    const d = new Date(ms + tzOffset(ms, tz));
    return d.toISOString().slice(0, 16);
  }
  function fmtTime(ms, tz = state.settings.tz) {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: tz, weekday: 'short', day: '2-digit', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).format(new Date(ms));
  }
  const fmtP = (v) => (v == null || isNaN(v) ? '—' : v.toFixed(2));

  // ---------- Data ----------
  let available = [];        // ["2026-07", ...]
  const loadedMonths = new Set();
  let m1 = [];               // [[t,o,h,l,c,v], ...] sorted by time

  async function loadIndex() {
    try {
      const idx = await (await fetch('/data/index.json')).json();
      available = idx.months || [];
    } catch {
      available = [];
    }
  }
  const monthOf = (ms) => new Date(ms).toISOString().slice(0, 7);
  async function ensureMonths() {
    // Load every downloaded month, so the chart has full history before any replay start.
    const need = available;
    const missing = need.filter((m) => !loadedMonths.has(m));
    if (!missing.length) return;
    $('#loading').classList.remove('hidden');
    const parts = await Promise.all(missing.map((m) => fetch(`/data/m1/${m}.json`).then((r) => r.json())));
    missing.forEach((m) => loadedMonths.add(m));
    m1 = m1.concat(...parts).sort((a, b) => a[0] - b[0]);
    $('#loading').classList.add('hidden');
  }
  // last index with time < ms
  function indexBefore(ms) {
    let lo = 0, hi = m1.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (m1[mid][0] < ms) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }

  // ---------- Replay engine ----------
  let cursor = -1;   // index of the last revealed 1-minute bar
  let live = true;   // true = showing the latest candle (no replay running)
  let bars = [];     // aggregated bars currently on the chart
  let timer = null;

  const tfMin = () => TF[state.settings.tf];
  // Start time of the candle that holds minute t. Up to 1h, candles line up with the
  // clock. 4h and 1D candles follow the gold trading day, which opens at 17:00 New York
  // (like TradingView and brokers): 1D runs 17:00 to 17:00, 4h opens at 17, 21, 01, 05,
  // 09 and 13 New York. Sunday evening's open belongs to Monday's candle, so there is
  // no stub Sunday candle. DST changes happen at weekends, when gold is closed.
  const NY_DAY_OPEN = 17 * 3600000;
  function candleStart(t, size) {
    if (size < 240 * MIN) return Math.floor(t / size) * size;
    const off = nyOffset(t);
    const local = t + off - NY_DAY_OPEN;
    return Math.floor(local / size) * size + NY_DAY_OPEN - off;
  }
  const bucket = (t) => candleStart(t, tfMin() * MIN);
  const toK = (b) => ({ timestamp: b[0], open: b[1], high: b[2], low: b[3], close: b[4], volume: b[5] });

  function aggregateAll() {
    bars = [];
    for (let i = 0; i <= cursor; i++) addToBars(m1[i]);
  }
  function addToBars(r) {
    const bt = bucket(r[0]);
    const last = bars[bars.length - 1];
    if (last && last[0] === bt) {
      last[2] = Math.max(last[2], r[2]);
      last[3] = Math.min(last[3], r[3]);
      last[4] = r[4];
      last[5] += r[5];
      return last;
    }
    const b = [bt, r[1], r[2], r[3], r[4], r[5]];
    bars.push(b);
    return b;
  }

  function rebuild(scroll = true) {
    aggregateAll();
    chart.applyNewData(bars.map(toK));
    restoreOverlays();
    updateContext(true); // first: OB labels steer around the trend box
    updateOrderBlocks(true);
    updateLiquidity(true);
    updateFvgs(true);
    updateStructure(true);
    updateRanges(true);
    drawTradeMarks();
    if (scroll) chart.scrollToRealTime();
    updateQuote();
  }

  function advanceOne() {
    if (cursor >= m1.length - 1) {
      pause();
      toast('End of downloaded data. Run "npm run fetch" to get newer data.');
      return false;
    }
    cursor++;
    const r = m1[cursor];
    const b = addToBars(r);
    chart.updateData(toK(b));
    checkPosition(r);
    updateQuote();
    return true;
  }
  // Reveal the rest of the current candle (or the next whole candle).
  function stepCandle() {
    if (!advanceOne()) return;
    const bt = bucket(m1[cursor][0]);
    while (cursor < m1.length - 1 && bucket(m1[cursor + 1][0]) === bt) {
      if (!advanceOne()) return;
    }
  }
  function step() {
    if (state.settings.stepMode === 'minute') advanceOne(); else stepCandle();
    updateOrderBlocks();
    updateLiquidity();
    updateFvgs();
    updateStructure();
    updateRanges();
    updateContext();
    persistCursor();
  }

  // Go back one candle (or one minute in minute mode). Trades are rolled back so
  // the log always matches what has been revealed: trades opened after the new
  // time are removed, and trades closed after it are reopened.
  function stepBack() {
    pause();
    if (cursor <= 0) return;
    const was = m1[cursor][0] + MIN;
    if (state.settings.stepMode === 'minute') {
      cursor--;
    } else {
      const bt = bucket(m1[cursor][0]);
      while (cursor > 0 && bucket(m1[cursor][0]) === bt) cursor--;
    }
    const now = m1[cursor][0] + MIN;
    const before = state.trades.length;
    // Only trades inside the candles just stepped over are undone; trades from
    // other dates (an earlier or later replay) are never touched.
    const inStep = (ms) => ms > now && ms <= was;
    state.trades = state.trades.filter((t) => !own(t) || !inStep(t.entryTime));
    let reopened = 0;
    for (const t of state.trades) {
      if (!own(t)) continue;
      if (t.exit != null && inStep(t.exitTime) && t.entryTime <= now) {
        Object.assign(t, { exit: null, exitTime: null, reason: null, pts: null, r: null, durationMin: null, pnlUsd: null });
        recomputeExcursion(t, now);
        reopened++;
      } else if (t.exit == null && t.entryTime <= now) recomputeExcursion(t, now);
    }
    const removed = before - state.trades.length;
    if (removed) toast(`Undid ${removed} trade${removed > 1 ? 's' : ''} opened after this point.`);
    else if (reopened) toast('Trade reopened: it closed after this point.');
    rebuild();
    renderTags();
    renderLog();
    persistCursor(true);
  }

  function play() {
    if (timer) return;
    $('#btnPlay').textContent = '⏸';
    timer = setInterval(step, 1000 / state.settings.speed);
  }
  function pause() {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
    $('#btnPlay').textContent = '▶';
    persistCursor(true);
  }
  let lastPersist = 0;
  function persistCursor(force) {
    if (cursor < 0 || live) return;
    state.settings.cursorTime = m1[cursor][0];
    if (force || Date.now() - lastPersist > 3000) {
      lastPersist = Date.now();
      save();
    }
  }

  async function startAt(utcMs, resumed = false) {
    pause();
    if (isNaN(utcMs)) return toast('Pick a date and time first.');
    if (!available.length) return toast('No data downloaded yet. Run "npm run fetch".');
    if (monthOf(utcMs) < available[0]) {
      return toast(`Data starts in ${available[0]}. Run "npm run fetch -- ${monthOf(utcMs)}" to download older months.`, 6000);
    }
    const open = openTrade();
    const at = state.settings.cursorTime;
    await ensureMonths(open && at != null ? Math.min(utcMs, at) : utcMs);
    const i = indexBefore(utcMs);
    if (i < 0) return toast('No data before that time.');
    // A trade can only be managed on the candles it lives on. Jumping anywhere else
    // closes it at market at the replay position where you left it.
    let settled = null;
    if (open && at != null && m1[i][0] !== at) {
      const k = indexBefore(at + 1);
      if (k >= 0 && m1[k][0] === at) {
        const r = m1[k];
        closeTrade(open, open.side === 'buy' ? r[4] : r[4] + spread(), Math.max(at + MIN, open.entryTime), 'Closed on jump');
        settled = open;
      }
    }
    cursor = i;
    live = false;
    state.settings.cursorTime = m1[cursor][0];
    save();
    rebuild();
    setModeUi();
    if (settled) {
      toast(`Your open ${settled.side === 'buy' ? 'long' : 'short'} was closed at ${fmtP(settled.exit)} (${settled.r >= 0 ? '+' : ''}${settled.r}R), where you left it, because you moved to another time.`, 6000);
    } else if (resumed) toast(`Resumed your replay at ${fmtTime(m1[cursor][0] + MIN)}`);
  }

  // ---------- Latest (no replay) ----------
  // The chart opens on the newest downloaded candle. Starting a replay hides the
  // future; "Back to latest" returns here (your replay position stays saved).
  function setModeUi() {
    $('#modeBadge').textContent = live ? 'LATEST' : 'REPLAY';
    $('#modeBadge').classList.toggle('replay', !live);
    $('#btnLatest').classList.toggle('hidden', live);
    const ct = state.settings.cursorTime;
    $('#btnResume').classList.toggle('hidden', !live || !ct);
    if (ct) $('#btnResume').textContent = `Resume replay · ${fmtTime(ct + MIN).replace(/^\w+, /, '')}`;
    for (const id of ['#btnBack', '#btnPlay', '#btnStep']) $(id).disabled = live;
    $('#panel').classList.toggle('livemode', live);
  }

  async function goLatest() {
    pause();
    if (!available.length) return;
    const last = available[available.length - 1];
    await ensureMonths(Date.UTC(+last.slice(0, 4), +last.slice(5, 7) - 1, 1));
    if (!m1.length) return;
    live = true;
    cursor = m1.length - 1;
    rebuild();
    setModeUi();
  }

  // Ask the local server to download the newest candles from Dukascopy, then
  // reload the months that changed.
  let refreshBusy = false;
  async function refreshLatest(manual) {
    if (refreshBusy) return;
    refreshBusy = true;
    $('#btnRefresh').disabled = true;
    $('#btnRefresh').textContent = 'Updating…';
    try {
      const r = await fetch('/api/refresh', { method: 'POST' });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error || 'failed');
      const before = m1.length ? m1[m1.length - 1][0] : 0;
      const keepT = cursor >= 0 ? m1[cursor][0] : null;
      await loadIndex();
      // Re-read the newest loaded month (it may have grown) and any month after it.
      const newest = [...loadedMonths].sort().pop() || available[available.length - 1];
      const reload = available.filter((m) => m >= newest);
      const parts = await Promise.all(reload.map((m) => fetch(`/data/m1/${m}.json`, { cache: 'no-store' }).then((x) => x.json())));
      const drop = new Set(reload);
      m1 = m1.filter((row) => !drop.has(monthOf(row[0]))).concat(...parts).sort((a, b) => a[0] - b[0]);
      reload.forEach((m) => loadedMonths.add(m));
      const after = m1.length ? m1[m1.length - 1][0] : 0;
      if (live) {
        cursor = m1.length - 1;
        rebuild();
      } else if (keepT != null) {
        cursor = indexBefore(keepT + 1);
      }
      setModeUi();
      updateQuote();
      if (manual || after > before) {
        toast(after > before ? `Data updated to ${fmtTime(after + MIN)}` : `Already up to date (${fmtTime(after + MIN)})`);
      }
    } catch (err) {
      if (manual) toast(`Couldn't update data: ${err.message}. Check your internet connection.`, 5000);
    } finally {
      refreshBusy = false;
      $('#btnRefresh').disabled = false;
      $('#btnRefresh').textContent = '⟳ Update data';
    }
  }

  // ---------- Chart ----------
  const chart = kc.init('chart', { styles: 'dark', timezone: DEFAULT_SETTINGS.tz });
  chart.setStyles({
    grid: { horizontal: { color: '#1f2430' }, vertical: { color: '#1f2430' } },
    candle: {
      bar: {
        upColor: '#089981', downColor: '#f23645', noChangeColor: '#787b86',
        upBorderColor: '#089981', downBorderColor: '#f23645', noChangeBorderColor: '#787b86',
        upWickColor: '#089981', downWickColor: '#f23645', noChangeWickColor: '#787b86',
      },
      priceMark: {
        last: { upColor: '#089981', downColor: '#f23645', noChangeColor: '#787b86' },
        high: { color: '#d1d4dc' }, low: { color: '#d1d4dc' },
      },
      tooltip: { showRule: 'always' },
    },
    xAxis: { axisLine: { color: '#2a2e39' }, tickText: { color: '#b2b5be' } },
    yAxis: { axisLine: { color: '#2a2e39' }, tickText: { color: '#b2b5be' } },
    separator: { color: '#2a2e39' },
    crosshair: {
      horizontal: { line: { color: '#9598a1' }, text: { backgroundColor: '#363a45' } },
      vertical: { line: { color: '#9598a1' }, text: { backgroundColor: '#363a45' } },
    },
  });
  chart.setPriceVolumePrecision(2, 2);
  chart.setOffsetRightDistance(140);
  new ResizeObserver(() => chart.resize()).observe($('#chart'));

  // Rectangle tool (for order blocks / zones)
  kc.registerOverlay({
    name: 'zone',
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: ({ coordinates }) => {
      if (coordinates.length < 2) return [];
      const [a, b] = coordinates;
      return [{
        type: 'polygon',
        attrs: { coordinates: [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }] },
        styles: { style: 'stroke_fill', color: 'rgba(255, 183, 77, 0.16)', borderColor: '#ffb74d', borderSize: 1 },
      }];
    },
  });

  // ---------- Fib retracement (TradingView style) ----------
  // Click the start (e.g. swing low) then the end (swing high): level 1 sits at the
  // start, level 0 at the end, like TradingView. Coloured bands between levels,
  // price labels on the left, dashed trend line between the two points.
  const FIB_LEVELS = [
    [0, '#787b86'], [0.236, '#f23645'], [0.382, '#ff9800'], [0.5, '#4caf50'],
    [0.618, '#089981'], [0.786, '#00bcd4'], [1, '#787b86'], [1.618, '#2962ff'],
    [2.618, '#f23645'], [3.618, '#9c27b0'], [4.236, '#e91e63'],
  ];
  const hexA = (hex, a) => {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
  };
  kc.registerOverlay({
    name: 'fibRetracement',
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: ({ overlay, coordinates, yAxis }) => {
      if (coordinates.length < 2 || !yAxis) return [];
      const [c0, c1] = coordinates;
      const [p0, p1] = overlay.points;
      if (p0?.value == null || p1?.value == null) return [];
      const xl = Math.min(c0.x, c1.x), xr = Math.max(c0.x, c1.x);
      const levels = FIB_LEVELS.filter(([lv]) => state.settings.fibExt || lv <= 1).map(([lv, color]) => {
        const price = p1.value + (p0.value - p1.value) * lv;
        return { lv, color, price, y: yAxis.convertToPixel(price) };
      });
      const figs = [];
      for (let i = 0; i < levels.length - 1; i++) {
        const a = levels[i], b = levels[i + 1];
        figs.push({
          type: 'polygon',
          attrs: { coordinates: [{ x: xl, y: a.y }, { x: xr, y: a.y }, { x: xr, y: b.y }, { x: xl, y: b.y }] },
          styles: { style: 'fill', color: hexA(b.color, 0.12) },
        });
      }
      // Labels sit left of the fib like TradingView; if there's no room, just inside it.
      const outside = xl - 4 - 105 >= 0;
      for (const l of levels) {
        figs.push({ type: 'line', attrs: { coordinates: [{ x: xl, y: l.y }, { x: xr, y: l.y }] }, styles: { color: l.color, size: 1 } });
        figs.push({
          type: 'text', ignoreEvent: true,
          attrs: {
            x: outside ? xl - 4 : xl + 4, y: l.y, text: `${l.lv} (${l.price.toFixed(2)})`,
            align: outside ? 'right' : 'left', baseline: outside ? 'middle' : 'bottom',
          },
          styles: { color: l.color, size: 11, backgroundColor: 'transparent', paddingLeft: 0, paddingRight: 0, paddingTop: 0, paddingBottom: 0 },
        });
      }
      figs.push({
        type: 'line', ignoreEvent: true,
        attrs: { coordinates: [c0, c1] },
        styles: { color: '#9598a1', size: 1, style: 'dashed', dashedValue: [4, 4] },
      });
      return figs;
    },
  });

  // ---------- Trend-based fib extension (TradingView style) ----------
  // Three clicks: A = start of the move, B = end of the move, C = end of the pullback.
  // Each level is projected from C by the A→B move: price = C + (B − A) × level,
  // so 1 = an equal leg (AB = CD) and 1.618 / 2.618 are the usual extension targets.
  // Levels run from C to the right; dashed lines join A → B → C.
  function fibLevelFigures(levels, xl, xr) {
    const figs = [];
    for (let i = 0; i < levels.length - 1; i++) {
      const a = levels[i], b = levels[i + 1];
      figs.push({
        type: 'polygon',
        attrs: { coordinates: [{ x: xl, y: a.y }, { x: xr, y: a.y }, { x: xr, y: b.y }, { x: xl, y: b.y }] },
        styles: { style: 'fill', color: hexA(b.color, 0.12) },
      });
    }
    for (const l of levels) {
      figs.push({ type: 'line', attrs: { coordinates: [{ x: xl, y: l.y }, { x: xr, y: l.y }] }, styles: { color: l.color, size: 1 } });
      figs.push({
        type: 'text', ignoreEvent: true,
        attrs: { x: xl + 4, y: l.y, text: `${l.lv} (${l.price.toFixed(2)})`, align: 'left', baseline: 'bottom' },
        styles: { color: l.color, size: 11, backgroundColor: 'transparent', paddingLeft: 0, paddingRight: 0, paddingTop: 0, paddingBottom: 0 },
      });
    }
    return figs;
  }
  kc.registerOverlay({
    name: 'fibExtension',
    totalStep: 4,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: ({ overlay, coordinates, yAxis }) => {
      if (coordinates.length < 2 || !yAxis) return [];
      const dashed = { color: '#9598a1', size: 1, style: 'dashed', dashedValue: [4, 4] };
      const trend = [{ type: 'line', ignoreEvent: true, attrs: { coordinates: coordinates.slice(0, 3) }, styles: dashed }];
      if (coordinates.length < 3) return trend;
      const [pa, pb, pc] = overlay.points;
      if (pa?.value == null || pb?.value == null || pc?.value == null) return trend;
      const [ca, , cc] = coordinates;
      const xl = cc.x;
      const xr = xl + Math.max(Math.abs(cc.x - ca.x), 80);
      const move = pb.value - pa.value;
      const levels = FIB_LEVELS.map(([lv, color]) => {
        const price = pc.value + move * lv;
        return { lv, color, price, y: yAxis.convertToPixel(price) };
      });
      return [...fibLevelFigures(levels, xl, xr), ...trend];
    },
  });

  // ---------- Long / Short position tool ----------
  // Points: [0] entry, [1] target, [2] stop, all at the same (left edge) time,
  // and [3] the width handle on the right edge at the entry price. The right edge is
  // often in the future (no candle there yet), so it is tracked by bar index and
  // saved as extendData.w = width in bars. The status is worked out from revealed 1-minute
  // bars only: waiting -> entry touched -> stop or target (stop first if both hit
  // in the same minute).
  const posCache = new Map();
  function positionStatus(isLong, t0, entry, target, stop) {
    if (cursor < 0) return null;
    const key = `${isLong}|${t0}|${entry}|${target}|${stop}|${cursor}|${state.settings.tf}`;
    if (posCache.has(key)) return posCache.get(key);
    let i = indexBefore(t0 + tfMin() * MIN) + 1; // start after the placement candle
    let filled = false, res = { kind: 'waiting' };
    for (; i <= cursor && i < m1.length; i++) {
      const [, , h, l, c] = m1[i];
      if (!filled) {
        if (l <= entry && h >= entry) filled = true; else continue;
      }
      const hitStop = isLong ? l <= stop : h >= stop;
      const hitTarget = isLong ? h >= target : l <= target;
      if (hitStop) { res = { kind: 'stop' }; break; }
      if (hitTarget) { res = { kind: 'target' }; break; }
      res = { kind: 'open', pts: isLong ? c - entry : entry - c };
    }
    if (posCache.size > 500) posCache.clear();
    posCache.set(key, res);
    return res;
  }

  function registerPositionTool(name, isLong) {
    kc.registerOverlay({
      name,
      totalStep: 5,
      needDefaultPointFigure: true,
      needDefaultXAxisFigure: false,
      needDefaultYAxisFigure: true,
      createPointFigures: ({ overlay, coordinates, barSpace, bounding }) => {
        if (coordinates.length < 3) return [];
        const [ce, ct, cs] = coordinates;
        const [pe, pt, ps] = overlay.points;
        const x0 = ce.x;
        const x1 = coordinates[3] ? Math.max(coordinates[3].x, x0 + barSpace.bar) : x0 + (overlay.extendData?.w || 40) * barSpace.bar;
        const box = (y1, y2, fill, border) => ({
          type: 'polygon',
          attrs: { coordinates: [{ x: x0, y: y1 }, { x: x1, y: y1 }, { x: x1, y: y2 }, { x: x0, y: y2 }] },
          styles: { style: 'stroke_fill', color: fill, borderColor: border, borderSize: 1 },
        });
        const tPts = Math.abs(pt.value - pe.value);
        const sPts = Math.abs(pe.value - ps.value);
        const rr = sPts ? (tPts / sPts).toFixed(2) : '—';
        const pct = (p) => ((p / pe.value) * 100).toFixed(2);
        // Keep labels inside the chart even when the tool runs past the right edge.
        const label = (x, y, text, bg, baseline) => {
          const half = text.length * 3.3 + 8;
          const lx = Math.max(half + 2, Math.min(x, bounding.width - half - 2));
          return {
          type: 'text',
          ignoreEvent: true,
          attrs: { x: lx, y, text, align: 'center', baseline },
          styles: {
            style: 'fill', color: '#ffffff', size: 11, backgroundColor: bg, borderRadius: 2,
            paddingLeft: 5, paddingRight: 5, paddingTop: 3, paddingBottom: 3,
          },
          };
        };
        const mid = (x0 + x1) / 2;
        const st = positionStatus(isLong, pe.timestamp, pe.value, pt.value, ps.value);
        let status = 'Waiting for entry', stBg = '#434651';
        if (st?.kind === 'open') {
          status = `Open ${st.pts >= 0 ? '+' : ''}${st.pts.toFixed(2)} (${(st.pts / (sPts || 1)).toFixed(2)}R)`;
          stBg = st.pts >= 0 ? '#089981' : '#f23645';
        } else if (st?.kind === 'target') { status = `Target hit +${rr}R`; stBg = '#089981'; }
        else if (st?.kind === 'stop') { status = 'Stop hit −1R'; stBg = '#f23645'; }
        const topY = Math.min(ct.y, cs.y), botY = Math.max(ct.y, cs.y);
        const targetIsTop = ct.y < cs.y;
        return [
          box(ce.y, ct.y, 'rgba(8, 153, 129, 0.22)', 'rgba(8, 153, 129, 0.6)'),
          box(ce.y, cs.y, 'rgba(242, 54, 69, 0.22)', 'rgba(242, 54, 69, 0.6)'),
          { type: 'line', attrs: { coordinates: [{ x: x0, y: ce.y }, { x: x1, y: ce.y }] }, styles: { color: '#b2b5be', size: 1 } },
          label(mid, targetIsTop ? topY - 3 : botY + 3, `Target ${tPts.toFixed(2)} (${pct(tPts)}%)`, '#089981', targetIsTop ? 'bottom' : 'top'),
          label(mid, targetIsTop ? botY + 3 : topY - 3, `Stop ${sPts.toFixed(2)} (${pct(sPts)}%)`, '#f23645', targetIsTop ? 'top' : 'bottom'),
          label(mid, ce.y, `${isLong ? 'Long' : 'Short'} ${fmtP(pe.value)} · R:R ${rr} · ${status}`, stBg, 'middle'),
        ];
      },
      // Entry/target/stop handles stay on the left edge (only prices move);
      // the right handle only changes the width and stays at the entry price.
      performEventPressedMove: ({ points, performPointIndex, performPoint }) => {
        // The chart also calls this once on creation, before points have bar indexes.
        const right = points[3];
        const num = (v) => typeof v === 'number' && isFinite(v);
        if (performPointIndex === 0) {
          const width = right && num(right.dataIndex) && num(points[1].dataIndex) ? right.dataIndex - points[1].dataIndex : null;
          for (const p of [points[1], points[2]]) { p.timestamp = performPoint.timestamp; p.dataIndex = performPoint.dataIndex; }
          if (right && width != null && num(performPoint.dataIndex)) {
            right.dataIndex = performPoint.dataIndex + width;
            right.timestamp = undefined;
          }
          if (right) right.value = performPoint.value;
        } else if (performPointIndex === 3) {
          if (num(points[0].dataIndex) && num(performPoint.dataIndex)) {
            performPoint.dataIndex = Math.max(points[0].dataIndex + 2, performPoint.dataIndex);
          }
          performPoint.timestamp = undefined;
          performPoint.value = points[0].value;
        } else {
          performPoint.timestamp = points[0].timestamp;
          performPoint.dataIndex = points[0].dataIndex;
        }
      },
    });
  }
  registerPositionTool('longPosition', true);
  registerPositionTool('shortPosition', false);

  // Invisible one-click placer used to create a position tool.
  kc.registerOverlay({ name: 'posAnchor', totalStep: 2, needDefaultPointFigure: true, createPointFigures: () => [] });

  function placePosition(kind) {
    chart.createOverlay({
      name: 'posAnchor', groupId: 'anchor', mode: overlayMode(),
      onDrawEnd: (e) => {
        const p = e.overlay.points[0];
        chart.removeOverlay(e.overlay.id);
        const isLong = kind === 'longPosition';
        const sl = Number(state.settings.sl) > 0 ? Number(state.settings.sl) : 5;
        const tp = Number(state.settings.tp) > 0 ? Number(state.settings.tp) : sl * 2;
        const t = pointTime(p);
        const pts = [
          { timestamp: t, value: p.value },
          { timestamp: t, value: isLong ? p.value + tp : p.value - tp },
          { timestamp: t, value: isLong ? p.value - sl : p.value + sl },
          { dataIndex: barIndexAt(t) + 40, value: p.value },
        ];
        const id = chart.createOverlay({
          name: kind, groupId: 'drawing', points: pts, extendData: { w: 40 },
          mode: overlayMode(), ...drawingCallbacks,
        });
        const o = id && chart.getOverlayById(id);
        if (o) storeOverlay(o);
        setTool('cursor');
        return false;
      },
    });
  }

  // ---------- Order Blocks ----------
  // Three states, each drawn differently:
  //   Valid     = price hasn't come back to the zone since it formed (solid border, stronger fill),
  //   Mitigated = price has traded back into the zone at least once but not closed through it
  //               (dashed border, lighter fill, small mark on the candle that first tapped it),
  //   Broken    = a candle CLOSED through the far side; the zone is no longer valid
  //               (faded, ends at that candle; shown only with the "+ broken" option).
  kc.registerOverlay({
    name: 'obZone',
    totalStep: 5,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ overlay, coordinates, bounding }) => {
      if (coordinates.length < 2) return [];
      const d = overlay.extendData || {};
      const [a, b, m, e] = coordinates;
      const bull = d.kind === 'bull';
      const rgb = bull ? '8, 153, 129' : '242, 54, 69';
      const top = Math.min(a.y, b.y), bot = Math.max(a.y, b.y);
      // HTF zone outside the visible prices: show a small arrow tag at the edge instead,
      // so you know it is there and how far away.
      if (d.htf && (bot < 0 || top > bounding.height)) {
        const above = bot < 0;
        const av = d.avoid;
        const tx = av ? av.w + 6 : 6;
        const range = `${Math.min(d.lo, d.hi).toFixed(2)}–${Math.max(d.lo, d.hi).toFixed(2)}`;
        return [{
          type: 'text', ignoreEvent: true,
          attrs: {
            x: tx, y: above ? 40 + (d.slot || 0) * 19 : bounding.height - 6 - (d.slot || 0) * 19,
            text: `${above ? '▲' : '▼'} ${d.htf} ${bull ? 'Bull' : 'Bear'} OB ${range}${d.dist != null ? ` · ${d.dist.toFixed(1)} pts away` : ''}`,
            align: 'left', baseline: above ? 'top' : 'bottom',
          },
          styles: {
            color: `rgba(${rgb}, 0.95)`, size: 11, weight: 'bold', backgroundColor: 'rgba(19, 23, 34, 0.85)',
            borderRadius: 3, paddingLeft: 4, paddingRight: 4, paddingTop: 2, paddingBottom: 2,
          },
        }];
      }
      const broken = d.status === 'broken';
      const x1 = broken && e ? e.x : bounding.width;
      const fill = d.status === 'valid' ? 0.2 : d.status === 'mitigated' ? 0.09 : 0.05;
      const border = d.htf ? 0.95 : d.status === 'valid' ? 0.75 : d.status === 'mitigated' ? 0.55 : 0.3;
      const figs = [{
        type: 'polygon', ignoreEvent: true,
        attrs: { coordinates: [{ x: a.x, y: top }, { x: x1, y: top }, { x: x1, y: bot }, { x: a.x, y: bot }] },
        styles: {
          style: 'stroke_fill', color: `rgba(${rgb}, ${d.htf ? fill * 0.6 : fill})`, borderColor: `rgba(${rgb}, ${border})`,
          borderSize: d.htf ? 2 : 1,
          borderStyle: d.status === 'valid' || d.htf ? 'solid' : 'dashed', borderDashedValue: [4, 3],
        },
      }];
      const marks = [d.sweep && 'sweep', d.fvg && 'FVG'].filter(Boolean);
      const label = `${d.sweep && d.fvg ? '★ ' : ''}${d.htf ? d.htf + ' ' : ''}${bull ? 'Bull' : 'Bear'} OB${marks.length ? ' · ' + marks.join(' + ') : ''}${d.status === 'valid' ? '' : d.status === 'mitigated' ? ' · mitigated' : ' · broken'}`;
      // Keep the label out from under the trend box in the top-left corner.
      let lx = Math.max(a.x, 0) + 3;
      // Clamp into the visible pane, so a zone that runs off the top/bottom still shows its label.
      // The top ~36px holds the candle's OHLC line, so drop below it when the zone allows.
      // (A thin zone up there gets its label just under it instead.)
      const ly = bull ? Math.min(bot, bounding.height) - 2 : top >= 36 ? top + 2 : bot > 54 ? 38 : bot + 2;
      const av = d.avoid;
      if (av && lx < av.w && ly - 14 < av.h) lx = av.w + 6;
      figs.push({
        type: 'text', ignoreEvent: true,
        attrs: { x: lx, y: ly, text: label, align: 'left', baseline: bull ? 'bottom' : 'top' },
        styles: {
          color: `rgba(${rgb}, ${broken ? 0.55 : 0.95})`, size: d.htf ? 11 : 10, weight: d.status === 'valid' || d.htf ? 'bold' : 'normal',
          backgroundColor: 'transparent', paddingLeft: 0, paddingRight: 0, paddingTop: 0, paddingBottom: 0,
        },
      });
      // Where price first came back into the zone.
      if (d.status !== 'valid' && m && d.tapped) {
        figs.push({
          type: 'circle', ignoreEvent: true,
          attrs: { x: m.x, y: bull ? top : bot, r: 2.5 },
          styles: { style: 'fill', color: `rgba(${rgb}, 0.9)` },
        });
      }
      return figs;
    },
  });

  // Finds order blocks using only the bars passed in (never future bars):
  //  1. A swing high/low is confirmed when `len` later bars fail to exceed it.
  //  2. A candle CLOSE beyond the latest swing is a break of structure (the displacement).
  //  3. Bullish OB = the last DOWN candle at the low the move started from (the lowest
  //     candle between the swing and the break, or the down candle just before it);
  //     bearish OB = the last UP candle at the high the move started from.
  //  4. Quality marks, for the sweep -> OB -> FVG model:
  //       sweep = the OB candle took out an earlier small swing low/high (liquidity grab),
  //       FVG   = the move away from the OB left a fair value gap.
  //  5. After the break: the first wick back into the zone = mitigated;
  //     a CLOSE through the far side = broken.
  function findOrderBlocks(list, len) {
    const obs = [];
    let os = -1, top = null, btm = null;
    // Small pivots (2 bars each side) are the liquidity an OB candle can sweep.
    const isPivLow = (i) => i >= 2 && i + 2 < list.length && list[i][3] < list[i - 1][3] && list[i][3] < list[i - 2][3]
      && list[i][3] <= list[i + 1][3] && list[i][3] <= list[i + 2][3];
    const isPivHigh = (i) => i >= 2 && i + 2 < list.length && list[i][2] > list[i - 1][2] && list[i][2] > list[i - 2][2]
      && list[i][2] >= list[i + 1][2] && list[i][2] >= list[i + 2][2];
    const swept = (bull, oi) => {
      // Was a pivot from the 60 bars before the OB still intact, then taken by the OB candle?
      let ext = bull ? Infinity : -Infinity;
      for (let i = oi - 1; i >= Math.max(2, oi - 60); i--) {
        // ext = most extreme price between pivot i and the OB candle (exclusive)
        if (i + 2 < oi) {
          if (bull && isPivLow(i) && list[i][3] < ext && list[oi][3] < list[i][3]) return true;
          if (!bull && isPivHigh(i) && list[i][2] > ext && list[oi][2] > list[i][2]) return true;
        }
        ext = bull ? Math.min(ext, list[i][3]) : Math.max(ext, list[i][2]);
      }
      return false;
    };
    const hasFvg = (bull, from, to) => {
      for (let i = from + 2; i <= to; i++) {
        if (bull ? list[i][3] > list[i - 2][2] : list[i][2] < list[i - 2][3]) return true;
      }
      return false;
    };
    for (let n = len; n < list.length; n++) {
      const j = n - len;
      let upper = -Infinity, lower = Infinity;
      for (let k = j + 1; k <= n; k++) {
        if (list[k][2] > upper) upper = list[k][2];
        if (list[k][3] < lower) lower = list[k][3];
      }
      let next = os;
      if (list[j][2] > upper) next = 0;
      else if (list[j][3] < lower) next = 1;
      if (next === 0 && os !== 0) top = { price: list[j][2], idx: j, crossed: false };
      if (next === 1 && os !== 1) btm = { price: list[j][3], idx: j, crossed: false };
      os = next;

      const [t, , h, l, close] = list[n];
      // Update zones that already exist with this candle.
      for (const z of obs) {
        if (z.status === 'broken') continue;
        if (z.kind === 'bull') {
          if (close < z.bottom) { z.status = 'broken'; z.brokenAt = t; }
          else if (z.status === 'valid' && l <= z.top) { z.status = 'mitigated'; z.tappedAt = t; }
        } else if (close > z.top) { z.status = 'broken'; z.brokenAt = t; }
        else if (z.status === 'valid' && h >= z.bottom) { z.status = 'mitigated'; z.tappedAt = t; }
      }
      const make = (kind, from) => {
        const bull = kind === 'bull';
        // The extreme the displacement started from...
        let x = n - 1;
        for (let k = from; k < n; k++) if (bull ? list[k][3] < list[x][3] : list[k][2] > list[x][2]) x = k;
        // ...and the last opposite-colour candle at or just before it.
        let oi = x;
        for (let k = x; k >= Math.max(from, x - 3); k--) {
          const down = list[k][4] < list[k][1];
          if (bull ? down : !down && list[k][4] !== list[k][1]) { oi = k; break; }
        }
        const top = Math.max(list[oi][2], bull ? -Infinity : list[x][2]);
        const bottom = Math.min(list[oi][3], bull ? list[x][3] : Infinity);
        obs.push({
          kind, t: list[oi][0], top, bottom, status: 'valid', formedAt: t,
          sweep: swept(bull, x), fvg: hasFvg(bull, oi, n),
        });
      };
      if (top && !top.crossed && close > top.price) { top.crossed = true; make('bull', top.idx); }
      if (btm && !btm.crossed && close < btm.price) { btm.crossed = true; make('bear', btm.idx); }
    }
    return obs;
  }

  let obSignature = '';
  function updateOrderBlocks(force) {
    if (force) obSignature = '';
    if (!state.settings.ob || bars.length < 3) {
      if (obSignature !== 'off') { chart.removeOverlay({ groupId: 'ob' }); obSignature = 'off'; }
      return;
    }
    // Leave out a candle that is still forming (minute-by-minute mode).
    let end = bars.length;
    if (cursor < m1.length - 1 && bucket(m1[cursor + 1][0]) === bars[end - 1][0]) end--;
    const len = Math.max(2, Math.round(state.settings.obLen) || 7);
    const list = bars.slice(Math.max(0, end - 3000), end);
    const obs = findOrderBlocks(list, len);
    const show = Math.max(1, Math.round(state.settings.obShow) || 3);
    const mode = state.settings.obMode || 'live';
    // Show the zones closest to price (the ones you can trade next), not just the newest:
    // old unbroken zones far away would sit off-screen and hide the useful ones.
    const price = list[list.length - 1][4];
    const dist = (z) => (z.kind === 'bull' ? Math.max(0, price - z.top) : Math.max(0, z.bottom - price));
    const zones = [];
    for (const kind of ['bull', 'bear']) {
      const mine = obs.filter((z) => z.kind === kind);
      const live = mine.filter((z) => z.status !== 'broken' && (mode !== 'valid' || z.status === 'valid'));
      zones.push(...live.sort((x, y) => dist(x) - dist(y) || y.t - x.t).slice(0, show));
      if (mode === 'all') zones.push(...mine.filter((z) => z.status === 'broken').slice(-show));
    }
    const sig = zones.map((z) => `${z.kind}${z.t}${z.status}`).join('|');
    if (sig === obSignature) return;
    obSignature = sig;
    chart.removeOverlay({ groupId: 'ob' });
    const bb = $('#biasBox');
    const avoid = bb.classList.contains('hidden') ? null : { w: bb.offsetLeft + bb.offsetWidth, h: bb.offsetTop + bb.offsetHeight };
    for (const z of zones) {
      chart.createOverlay({
        name: 'obZone', groupId: 'ob', lock: true, zLevel: -1,
        extendData: { kind: z.kind, status: z.status, tapped: !!z.tappedAt, sweep: z.sweep, fvg: z.fvg, avoid },
        points: [
          { timestamp: z.t, value: z.top }, { timestamp: z.t, value: z.bottom },
          { timestamp: z.tappedAt || z.t, value: z.top }, { timestamp: z.brokenAt || z.t, value: z.top },
        ],
      });
    }
  }

  // ---------- Higher-timeframe order blocks ----------
  // The same order block rules run on 1h / 4h candles built from 1-minute data (closed
  // candles only), and the zones nearest to price are drawn on the chart you trade on,
  // with a thick border and a "1H" / "4H" label: the HTF zone is where you expect a
  // reaction, the lower timeframe is where you look for the entry.
  const HTF_OB_LEN = { '1h': 7, '4h': 5 };
  let htfObSignature = '';
  const htfObMemo = new Map();
  function updateHtfObs(force) {
    if (force) htfObSignature = '';
    const s = state.settings;
    const tfs = (s.htfObTfs || []).filter((tf) => TF[tf] > tfMin());
    if (!s.htfOb || cursor < 0 || !bars.length || !tfs.length) {
      if (htfObSignature !== 'off') { chart.removeOverlay({ groupId: 'htfob' }); htfObSignature = 'off'; }
      return;
    }
    const price = m1[cursor][4];
    const show = Math.max(1, Math.round(s.htfObShow) || 1);
    const zones = [];
    for (const tf of tfs) {
      let list = htfBars(tf);
      if (!htfLastClosed(list, TF[tf] * MIN)) list = list.slice(0, -1);
      // Zones only change when an HTF candle closes, so reuse the last result until then.
      const key = `${list.length}|${list.length ? list[list.length - 1][0] : 0}|${list.length ? list[0][0] : 0}`;
      let memo = htfObMemo.get(tf);
      if (!memo || memo.key !== key) { memo = { key, obs: findOrderBlocks(list.slice(-1500), HTF_OB_LEN[tf] || 5) }; htfObMemo.set(tf, memo); }
      const obs = memo.obs;
      const dist = (z) => (z.kind === 'bull' ? Math.max(0, price - z.top) : Math.max(0, z.bottom - price));
      for (const kind of ['bull', 'bear']) {
        const live = obs.filter((z) => z.kind === kind && z.status !== 'broken');
        zones.push(...live.sort((a, b) => dist(a) - dist(b) || b.t - a.t).slice(0, show).map((z) => ({ ...z, tf })));
      }
    }
    // A zone older than the chart's first candle starts at the left edge.
    const first = bars[0][0];
    const sig = zones.map((z) => `${z.tf}${z.kind}${z.t}${z.status}`).join('|') + `@${first}@${price.toFixed(1)}`;
    if (sig === htfObSignature) return;
    htfObSignature = sig;
    chart.removeOverlay({ groupId: 'htfob' });
    const bb = $('#biasBox');
    const avoid = bb.classList.contains('hidden') ? null : { w: bb.offsetLeft + bb.offsetWidth, h: bb.offsetTop + bb.offsetHeight };
    const slots = { bull: 0, bear: 0 };
    for (const z of zones) {
      const t0 = Math.max(z.t, first);
      const slot = slots[z.kind]++;
      chart.createOverlay({
        name: 'obZone', groupId: 'htfob', lock: true, zLevel: -1,
        extendData: {
          kind: z.kind, status: z.status, tapped: false, sweep: z.sweep, fvg: z.fvg, avoid, htf: z.tf.toUpperCase(),
          slot, lo: z.bottom, hi: z.top, dist: z.kind === 'bull' ? Math.max(0, price - z.top) : Math.max(0, z.bottom - price),
        },
        points: [
          { timestamp: t0, value: z.top }, { timestamp: t0, value: z.bottom },
          { timestamp: t0, value: z.top }, { timestamp: t0, value: z.top },
        ],
      });
    }
  }

  // ---------- Market structure: BOS / CHoCH ----------
  // Same swing rule as Order Blocks (a high/low that `len` later bars fail to exceed),
  // with its own length so you can keep OBs on a long swing and read structure on a short one.
  // A candle CLOSE beyond the latest swing high/low is a break:
  //   CHoCH = the first break against the current trend (trend has changed),
  //   BOS   = a break in the same direction as the trend (trend continues).
  // A wick through without a close is not a break (that's a sweep; see Liquidity).
  kc.registerOverlay({
    name: 'bosLine',
    totalStep: 3,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ overlay, coordinates }) => {
      if (coordinates.length < 2) return [];
      const [a, b] = coordinates;
      const d = overlay.extendData || {};
      const color = d.kind === 'bull' ? '#089981' : '#f23645';
      return [{
        type: 'line', ignoreEvent: true,
        attrs: { coordinates: [{ x: a.x, y: a.y }, { x: b.x, y: a.y }] },
        styles: { color, size: 1, style: 'dashed', dashedValue: [5, 3] },
      }, {
        type: 'text', ignoreEvent: true,
        attrs: { x: (a.x + b.x) / 2, y: d.kind === 'bull' ? a.y - 2 : a.y + 2, text: d.type, align: 'center', baseline: d.kind === 'bull' ? 'bottom' : 'top' },
        styles: { color, size: d.type === 'CHoCH' ? 11 : 10, weight: d.type === 'CHoCH' ? 'bold' : 'normal', backgroundColor: 'transparent', paddingLeft: 0, paddingRight: 0, paddingTop: 0, paddingBottom: 0 },
      }];
    },
  });

  function findStructure(list, len) {
    const out = [];
    let os = -1, top = null, btm = null, trend = 0;
    for (let n = len; n < list.length; n++) {
      const j = n - len;
      let upper = -Infinity, lower = Infinity;
      for (let k = j + 1; k <= n; k++) {
        if (list[k][2] > upper) upper = list[k][2];
        if (list[k][3] < lower) lower = list[k][3];
      }
      let next = os;
      if (list[j][2] > upper) next = 0;
      else if (list[j][3] < lower) next = 1;
      if (next === 0 && os !== 0) top = { price: list[j][2], t: list[j][0], crossed: false };
      if (next === 1 && os !== 1) btm = { price: list[j][3], t: list[j][0], crossed: false };
      os = next;
      const close = list[n][4];
      if (top && !top.crossed && close > top.price) {
        top.crossed = true;
        out.push({ kind: 'bull', type: trend === -1 ? 'CHoCH' : 'BOS', price: top.price, t0: top.t, t1: list[n][0] });
        trend = 1;
      }
      if (btm && !btm.crossed && close < btm.price) {
        btm.crossed = true;
        out.push({ kind: 'bear', type: trend === 1 ? 'CHoCH' : 'BOS', price: btm.price, t0: btm.t, t1: list[n][0] });
        trend = -1;
      }
    }
    return out;
  }

  let bosSignature = '';
  function updateStructure(force) {
    if (force) bosSignature = '';
    const s = state.settings;
    if (!s.bos || bars.length < 3) {
      if (bosSignature !== 'off') { chart.removeOverlay({ groupId: 'bos' }); bosSignature = 'off'; }
      return;
    }
    let end = bars.length;
    if (cursor < m1.length - 1 && bucket(m1[cursor + 1][0]) === bars[end - 1][0]) end--;
    const len = Math.max(2, Math.round(s.bosLen) || 5);
    const show = Math.max(1, Math.round(s.bosShow) || 6);
    const breaks = findStructure(bars.slice(Math.max(0, end - 3000), end), len).slice(-show);
    const sig = breaks.map((x) => `${x.type}${x.kind}${x.t1}`).join('|');
    if (sig === bosSignature) return;
    bosSignature = sig;
    chart.removeOverlay({ groupId: 'bos' });
    for (const x of breaks) {
      chart.createOverlay({
        name: 'bosLine', groupId: 'bos', lock: true, extendData: { kind: x.kind, type: x.type },
        points: [{ timestamp: x.t0, value: x.price }, { timestamp: x.t1, value: x.price }],
      });
    }
  }

  // ---------- Fair value gaps ----------
  // Three-candle imbalance. Bullish: candle 3's low is above candle 1's high; the gap
  // between them is the FVG (drawn from the middle candle). Bearish is the mirror.
  // As price trades back into a gap the box shrinks to the part still unfilled;
  // once it's completely filled it disappears. Only revealed, closed candles count.
  kc.registerOverlay({
    name: 'fvgZone',
    totalStep: 3,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ overlay, coordinates, bounding }) => {
      if (coordinates.length < 2) return [];
      const [a, b] = coordinates;
      const bull = overlay.extendData === 'bull';
      const c = bull ? '#29b6f6' : '#ff7043';
      return [{
        type: 'polygon', ignoreEvent: true,
        attrs: { coordinates: [{ x: a.x, y: a.y }, { x: bounding.width, y: a.y }, { x: bounding.width, y: b.y }, { x: a.x, y: b.y }] },
        styles: { style: 'stroke_fill', color: hexA(c, 0.14), borderColor: hexA(c, 0.45), borderSize: 1, borderStyle: 'dashed', borderDashedValue: [3, 3] },
      }, {
        type: 'text', ignoreEvent: true,
        attrs: { x: a.x + 3, y: (a.y + b.y) / 2, text: 'FVG', align: 'left', baseline: 'middle' },
        styles: { color: c, size: 10, backgroundColor: 'transparent', paddingLeft: 0, paddingRight: 0, paddingTop: 0, paddingBottom: 0 },
      }];
    },
  });

  function findFvgs(list, minSize) {
    const open = [];
    for (let i = 2; i < list.length; i++) {
      const [, , h, l] = list[i];
      // Fill existing gaps with this candle first (a gap can't be filled by the candle that made it).
      for (let k = open.length - 1; k >= 0; k--) {
        const g = open[k];
        if (g.kind === 'bull') {
          if (l <= g.bottom) open.splice(k, 1); else if (l < g.top) g.top = l;
        } else if (h >= g.top) open.splice(k, 1); else if (h > g.bottom) g.bottom = h;
      }
      const h1 = list[i - 2][2], l1 = list[i - 2][3];
      if (l > h1 && l - h1 >= minSize) open.push({ kind: 'bull', t: list[i - 1][0], top: l, bottom: h1 });
      if (h < l1 && l1 - h >= minSize) open.push({ kind: 'bear', t: list[i - 1][0], top: l1, bottom: h });
    }
    return open;
  }

  let fvgSignature = '';
  function updateFvgs(force) {
    if (force) fvgSignature = '';
    const s = state.settings;
    if (!s.fvg || bars.length < 3) {
      if (fvgSignature !== 'off') { chart.removeOverlay({ groupId: 'fvg' }); fvgSignature = 'off'; }
      return;
    }
    let end = bars.length;
    if (cursor < m1.length - 1 && bucket(m1[cursor + 1][0]) === bars[end - 1][0]) end--;
    const open = findFvgs(bars.slice(Math.max(0, end - 3000), end), Math.max(0, Number(s.fvgMin) || 0));
    const show = Math.max(1, Math.round(s.fvgShow) || 5);
    const zones = [...open.filter((g) => g.kind === 'bull').slice(-show), ...open.filter((g) => g.kind === 'bear').slice(-show)];
    const sig = zones.map((z) => `${z.kind}${z.t}${z.top}${z.bottom}`).join('|');
    if (sig === fvgSignature) return;
    fvgSignature = sig;
    chart.removeOverlay({ groupId: 'fvg' });
    for (const z of zones) {
      chart.createOverlay({
        name: 'fvgZone', groupId: 'fvg', lock: true, extendData: z.kind, zLevel: -1,
        points: [{ timestamp: z.t, value: z.top }, { timestamp: z.t, value: z.bottom }],
      });
    }
  }

  // ---------- Liquidity ----------
  // Lines where stops are resting. Active levels run to the right edge; once price
  // trades through one it stops at that candle and is marked:
  //   "sweep"  = wick through, candle closed back inside (a liquidity grab),
  //   "taken"  = candle closed beyond the level.
  // Everything is worked out from revealed bars only.
  kc.registerOverlay({
    name: 'liqLine',
    totalStep: 3,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ overlay, coordinates, bounding }) => {
      if (coordinates.length < 2) return [];
      const d = overlay.extendData || {};
      const [a, b] = coordinates;
      const active = !d.swept;
      const x1 = active ? bounding.width : b.x;
      const color = active ? d.color : hexA(d.color, 0.5);
      const figs = [{
        type: 'line', ignoreEvent: true,
        attrs: { coordinates: [{ x: a.x, y: a.y }, { x: x1, y: a.y }] },
        styles: { color, size: 1, style: d.dash ? 'dashed' : 'solid', dashedValue: [4, 3] },
      }];
      const txt = (x, text, align, c = color) => ({
        type: 'text', ignoreEvent: true,
        attrs: { x, y: a.y - 2, text, align, baseline: 'bottom' },
        styles: { color: c, size: 10, backgroundColor: 'transparent', paddingLeft: 0, paddingRight: 0, paddingTop: 0, paddingBottom: 0 },
      });
      if (active) {
        figs.push(txt(bounding.width - 6, d.label, 'right'));
      } else {
        figs.push(txt(a.x + 3, d.label, 'left'));
        figs.push({
          type: 'text', ignoreEvent: true,
          attrs: { x: b.x, y: a.y, text: '✕', align: 'center', baseline: 'middle' },
          styles: { color: d.color, size: 11, backgroundColor: 'transparent', paddingLeft: 0, paddingRight: 0, paddingTop: 0, paddingBottom: 0 },
        });
        figs.push({
          type: 'text', ignoreEvent: true,
          attrs: { x: b.x + 7, y: a.y, text: d.swept, align: 'left', baseline: 'middle' },
          styles: {
            color: d.color, size: 10, backgroundColor: 'rgba(19, 23, 34, 0.9)', borderRadius: 2,
            paddingLeft: 3, paddingRight: 3, paddingTop: 1, paddingBottom: 1,
          },
        });
      }
      return figs;
    },
  });

  const LIQ_COLORS = {
    bsl: '#ef5350', ssl: '#26a69a', day: '#ffb74d', week: '#ba68c8',
    Asia: '#90a4ae', London: '#4fc3f7', NY: '#ffd54f',
  };

  // Swing liquidity: a swing high/low with `len` bars on each side (confirmed `len`
  // bars later). Two still-untouched swings within a small distance are equal
  // highs/lows (EQH / EQL), a bigger pool of stops.
  function findSwingLiquidity(list, len) {
    const out = [];
    if (list.length < len * 2 + 2) return out;
    let rng = 0;
    for (const b of list) rng += b[2] - b[3];
    const tol = (rng / list.length) * 0.15;
    const active = { h: [], l: [] };
    for (let n = len * 2; n < list.length; n++) {
      const j = n - len; // candidate confirmed at bar n
      let isH = true, isL = true;
      for (let k = j - len; k <= j + len; k++) {
        if (k === j) continue;
        if (list[k][2] >= list[j][2]) isH = false;
        if (list[k][3] <= list[j][3]) isL = false;
      }
      if (isH) {
        const lv = { side: 'h', price: list[j][2], t: list[j][0], eq: false };
        for (const o of active.h) if (Math.abs(o.price - lv.price) <= tol) { o.eq = true; lv.eq = true; }
        active.h.push(lv); out.push(lv);
      }
      if (isL) {
        const lv = { side: 'l', price: list[j][3], t: list[j][0], eq: false };
        for (const o of active.l) if (Math.abs(o.price - lv.price) <= tol) { o.eq = true; lv.eq = true; }
        active.l.push(lv); out.push(lv);
      }
      // Check the next bar against every active level.
      const nb = list[n + 1];
      if (!nb) continue;
      for (const side of ['h', 'l']) {
        active[side] = active[side].filter((lv) => {
          const hit = side === 'h' ? nb[2] > lv.price : nb[3] < lv.price;
          if (!hit) return true;
          const closedBeyond = side === 'h' ? nb[4] > lv.price : nb[4] < lv.price;
          lv.sweptAt = nb[0];
          lv.swept = closedBeyond ? 'taken' : 'sweep';
          return false;
        });
      }
    }
    return out;
  }

  // Key levels from 1-minute data (so they're exact on every timeframe), using
  // New York time like most forex/gold traders: the trading day rolls over at
  // 17:00 New York. Sessions are the ICT kill zones in New York time:
  // Asia 20:00–00:00, London 02:00–05:00, New York 07:00–10:00.
  const HOUR = 60 * MIN, DAY = 24 * HOUR;
  const SESSIONS = [['Asia', 20, 24], ['London', 2, 5], ['NY', 7, 10]];
  const nyOffCache = new Map();
  function nyOffset(t) {
    const k = Math.floor(t / HOUR);
    if (!nyOffCache.has(k)) nyOffCache.set(k, tzOffset(k * HOUR, 'America/New_York'));
    return nyOffCache.get(k);
  }
  function findKeyLevels() {
    if (cursor < 0) return [];
    const now = m1[cursor][0];
    const from = Math.max(0, indexBefore(now - 16 * DAY) + 1);
    const days = new Map(), weeks = new Map(), sess = new Map();
    const upd = (map, key, r, extra) => {
      let x = map.get(key);
      if (!x) map.set(key, (x = { key, hi: -Infinity, lo: Infinity, hiT: 0, loT: 0, end: 0, ...extra }));
      if (r[2] > x.hi) { x.hi = r[2]; x.hiT = r[0]; }
      if (r[3] < x.lo) { x.lo = r[3]; x.loT = r[0]; }
      x.end = r[0];
    };
    let curDay = 0, curWeek = 0, curSess = null;
    for (let i = from; i <= cursor; i++) {
      const r = m1[i];
      const local = r[0] + nyOffset(r[0]);
      const day = Math.floor((local + 7 * HOUR) / DAY); // 17:00 NY -> next trading day
      const week = Math.floor((day + 3) / 7);            // weeks start Monday
      const hour = Math.floor((((local % DAY) + DAY) % DAY) / HOUR);
      upd(days, day, r); upd(weeks, week, r);
      curDay = day; curWeek = week; curSess = null;
      for (const [name, h0, h1] of SESSIONS) {
        if (hour >= h0 && hour < h1) { const k = `${day}|${name}`; upd(sess, k, r, { name }); curSess = k; }
      }
    }
    const prev = (map, cur) => [...map.values()].filter((x) => x.key < cur).pop();
    const levels = [];
    const add = (x, label, color) => {
      if (!x) return;
      levels.push({ side: 'h', price: x.hi, t: x.hiT, after: x.end, label: `${label}H`, color });
      levels.push({ side: 'l', price: x.lo, t: x.loT, after: x.end, label: `${label}L`, color });
    };
    add(prev(days, curDay), 'PD', LIQ_COLORS.day);
    add(prev(weeks, curWeek), 'PW', LIQ_COLORS.week);
    for (const [name] of SESSIONS) {
      const last = [...sess.values()].filter((x) => x.name === name && x.key !== curSess).pop();
      add(last, `${name} `, LIQ_COLORS[name]);
    }
    // When (if ever) each level was traded through after its period ended.
    for (const lv of levels) {
      for (let i = indexBefore(lv.after) + 2; i <= cursor; i++) {
        const r = m1[i];
        if (lv.side === 'h' ? r[2] > lv.price : r[3] < lv.price) {
          // Judge the close on the chart candle that holds this minute.
          const bt = bucket(r[0]);
          const bar = bars[barIndexAt(bt)];
          const c = bar && bar[0] === bt ? bar[4] : r[4];
          lv.sweptAt = bt;
          lv.swept = (lv.side === 'h' ? c > lv.price : c < lv.price) ? 'taken' : 'sweep';
          break;
        }
      }
    }
    return levels;
  }

  let liqSignature = '';
  function updateLiquidity(force) {
    if (force) liqSignature = '';
    const s = state.settings;
    if ((!s.liq && !s.keyLv) || bars.length < 3) {
      if (liqSignature !== 'off') { chart.removeOverlay({ groupId: 'liq' }); liqSignature = 'off'; }
      return;
    }
    const lines = [];
    if (s.liq) {
      let end = bars.length;
      if (cursor < m1.length - 1 && bucket(m1[cursor + 1][0]) === bars[end - 1][0]) end--;
      const len = Math.max(2, Math.round(s.liqLen) || 10);
      const show = Math.max(1, Math.round(s.liqShow) || 4);
      const all = findSwingLiquidity(bars.slice(Math.max(0, end - 3000), end), len);
      for (const side of ['h', 'l']) {
        const mine = all.filter((x) => x.side === side);
        const act = mine.filter((x) => !x.swept).slice(-show);
        const swept = mine.filter((x) => x.swept).slice(-show);
        for (const x of [...act, ...swept]) {
          const name = side === 'h' ? (x.eq ? 'EQH' : 'BSL') : (x.eq ? 'EQL' : 'SSL');
          lines.push({ ...x, label: name, color: side === 'h' ? LIQ_COLORS.bsl : LIQ_COLORS.ssl, dash: true });
        }
      }
    }
    if (s.keyLv) {
      // Levels at the same price (e.g. PDH made in the NY session) share one line.
      const merged = [];
      for (const x of findKeyLevels()) {
        const same = merged.find((m) => m.side === x.side && m.price === x.price);
        if (same) same.label += ` · ${x.label}`;
        else merged.push({ ...x, t: bucket(x.t) });
      }
      lines.push(...merged);
    }
    const sig = lines.map((x) => `${x.label}${x.t}${x.price}${x.swept || ''}${x.sweptAt || ''}`).join('|');
    if (sig === liqSignature) return;
    liqSignature = sig;
    chart.removeOverlay({ groupId: 'liq' });
    for (const x of lines) {
      chart.createOverlay({
        name: 'liqLine', groupId: 'liq', lock: true,
        extendData: { label: x.label, color: x.color, dash: !!x.dash, swept: x.swept || null },
        points: [{ timestamp: x.t, value: x.price }, { timestamp: x.sweptAt || x.t, value: x.price }],
      });
    }
  }

  // ---------- Range boxes + failed breakouts ----------
  // Grey box = consolidation still running. After a close outside it:
  //   "Breakout ↑/↓"        = breakout in progress (watching for a trap),
  //   "Failed breakout ↓/↑" = price closed back inside: the breakout was a trap,
  //   "Breakout held"       = no trap within the same number of candles.
  const RANGE_COLORS = { active: '#9598a1', up: '#26a69a', down: '#ef5350', heldUp: '#26a69a', heldDown: '#ef5350', failUp: '#ff9800', failDown: '#ff9800' };
  kc.registerOverlay({
    name: 'rangeBox',
    totalStep: 4,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ overlay, coordinates, bounding }) => {
      if (coordinates.length < 2) return [];
      const d = overlay.extendData || {};
      const [a, b, f] = coordinates;
      const col = RANGE_COLORS[d.status] || '#9598a1';
      const x1 = d.status === 'active' ? bounding.width : b.x;
      const txt = (x, y, text, color, align = 'left', baseline = 'bottom', bold = false) => ({
        type: 'text', ignoreEvent: true,
        attrs: { x, y, text, align, baseline },
        styles: { color, size: 10, weight: bold ? 'bold' : 'normal', backgroundColor: 'transparent', paddingLeft: 0, paddingRight: 0, paddingTop: 0, paddingBottom: 0 },
      });
      const top = Math.min(a.y, b.y), bot = Math.max(a.y, b.y);
      const figs = [{
        type: 'polygon', ignoreEvent: true,
        attrs: { coordinates: [{ x: a.x, y: top }, { x: x1, y: top }, { x: x1, y: bot }, { x: a.x, y: bot }] },
        styles: { style: 'stroke_fill', color: hexA('#9598a1', 0.07), borderColor: hexA(col, 0.6), borderSize: 1, borderStyle: 'dashed', borderDashedValue: [4, 3] },
      }];
      const labels = {
        active: 'Range', up: 'Breakout ↑', down: 'Breakout ↓', heldUp: 'Breakout held ↑', heldDown: 'Breakout held ↓',
        failUp: 'Range · breakout ↑ failed', failDown: 'Range · breakout ↓ failed',
      };
      figs.push(txt(a.x + 3, top - 2, labels[d.status] || 'Range', hexA(col, 0.9)));
      if ((d.status === 'failUp' || d.status === 'failDown') && f) {
        const down = d.status === 'failUp';
        figs.push(txt(f.x, f.y, '✕', '#ff9800', 'center', 'middle', true));
        figs.push(txt(f.x + 8, f.y, down ? 'Failed breakout ↓' : 'Failed breakout ↑', '#ff9800', 'left', 'middle', true));
      }
      return figs;
    },
  });

  // Range boxes: `len`+ candles whose total height is at most `k` × the average candle
  // range. A CLOSE outside the box is a breakout. If, within `len` candles, price closes
  // back inside past a quarter of the box, the breakout failed (a trap); otherwise it held.
  function findRanges(list, len, k) {
    const out = [];
    let avg = 0;
    const avgAt = (n) => {
      const a = Math.max(0, n - 100);
      let s = 0;
      for (let i = a; i <= n; i++) s += list[i][2] - list[i][3];
      return s / (n - a + 1);
    };
    let box = null;
    let n = len - 1;
    let minStart = 0; // a new box can't reach back before the last breakout
    while (n < list.length) {
      if (!box) {
        if (n - len + 1 < minStart) { n++; continue; }
        let hi = -Infinity, lo = Infinity;
        for (let i = n - len + 1; i <= n; i++) { if (list[i][2] > hi) hi = list[i][2]; if (list[i][3] < lo) lo = list[i][3]; }
        avg = avgAt(n);
        if (avg > 0 && hi - lo <= k * avg) {
          box = { top: hi, bottom: lo, t0: list[n - len + 1][0], t1: list[n][0], status: 'active' };
          out.push(box);
        }
        n++;
        continue;
      }
      const [t, , h, l, c] = list[n];
      if (box.status === 'active') {
        if (c > box.top) { box.status = 'up'; box.tBreak = t; box.iBreak = n; box.ext = h; minStart = n; }
        else if (c < box.bottom) { box.status = 'down'; box.tBreak = t; box.iBreak = n; box.ext = l; minStart = n; }
        else {
          box.t1 = t;
          // Wicks may poke out (sweeps); the box only grows while it stays tight.
          const nh = Math.max(box.top, h), nl = Math.min(box.bottom, l);
          if (nh - nl <= k * 1.25 * avg) { box.top = nh; box.bottom = nl; }
        }
        n++;
        continue;
      }
      // After a breakout: watch for the trap.
      const q = (box.top - box.bottom) * 0.25;
      if (box.status === 'up') {
        if (h > box.ext) box.ext = h;
        if (c < box.top - q) { box.status = 'failUp'; box.tFail = t; box.failPrice = c; box = null; n++; continue; }
      } else {
        if (l < box.ext) box.ext = l;
        if (c > box.bottom + q) { box.status = 'failDown'; box.tFail = t; box.failPrice = c; box = null; n++; continue; }
      }
      if (n - box.iBreak >= len) { box.status = box.status === 'up' ? 'heldUp' : 'heldDown'; box.tHeld = t; box = null; }
      n++;
    }
    return out;
  }

  let rangeSignature = '';
  function updateRanges(force) {
    if (force) rangeSignature = '';
    const s = state.settings;
    if (!s.range || bars.length < 3) {
      if (rangeSignature !== 'off') { chart.removeOverlay({ groupId: 'range' }); rangeSignature = 'off'; }
      return;
    }
    let end = bars.length;
    if (cursor < m1.length - 1 && bucket(m1[cursor + 1][0]) === bars[end - 1][0]) end--;
    const len = Math.max(5, Math.round(s.rangeLen) || 20);
    const k = Math.max(1, Number(s.rangeK) || 3);
    const boxes = findRanges(bars.slice(Math.max(0, end - 3000), end), len, k).slice(-(Math.max(1, Math.round(s.rangeShow) || 5)));
    const sig = boxes.map((b) => `${b.t0}${b.t1}${b.top}${b.bottom}${b.status}`).join('|');
    if (sig === rangeSignature) return;
    rangeSignature = sig;
    chart.removeOverlay({ groupId: 'range' });
    for (const b of boxes) {
      const pts = [{ timestamp: b.t0, value: b.top }, { timestamp: b.t1, value: b.bottom }];
      pts.push(b.tFail ? { timestamp: b.tFail, value: b.failPrice } : { timestamp: b.t1, value: b.bottom });
      chart.createOverlay({ name: 'rangeBox', groupId: 'range', lock: true, zLevel: -1, extendData: { status: b.status }, points: pts });
    }
  }

  // ---------- Session shading ----------
  // Shades the Asia, London and New York kill zones (New York time, same hours as Key levels).
  const SESSION_COLORS = { Asia: '#90a4ae', London: '#4fc3f7', NY: '#ffd54f' };
  kc.registerOverlay({
    name: 'sessionBox',
    totalStep: 3,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ overlay, coordinates, bounding, barSpace }) => {
      if (coordinates.length < 2) return [];
      const name = overlay.extendData;
      const c = SESSION_COLORS[name] || '#787b86';
      const half = (barSpace?.bar ?? 6) / 2;
      const x0 = coordinates[0].x - half, x1 = coordinates[1].x + half;
      return [{
        type: 'rect', ignoreEvent: true,
        attrs: { x: x0, y: 0, width: Math.max(1, x1 - x0), height: bounding.height },
        styles: { style: 'fill', color: hexA(c, 0.07) },
      }, {
        type: 'text', ignoreEvent: true,
        attrs: { x: x0 + 3, y: bounding.height - 4, text: name, align: 'left', baseline: 'bottom' },
        styles: { color: hexA(c, 0.75), size: 10, backgroundColor: 'transparent', paddingLeft: 0, paddingRight: 0, paddingTop: 0, paddingBottom: 0 },
      }];
    },
  });

  let sessSignature = '';
  function updateSessions(force) {
    if (force) sessSignature = '';
    if (!state.settings.sess || !bars.length || tfMin() > 60) {
      if (sessSignature !== 'off') { chart.removeOverlay({ groupId: 'sess' }); sessSignature = 'off'; }
      return;
    }
    // Walk the last ~12 days of chart candles and group consecutive ones by session.
    const from = Math.max(0, barIndexAt(bars[bars.length - 1][0] - 12 * DAY));
    const boxes = [];
    let curBox = null;
    for (let i = from; i < bars.length; i++) {
      const t = bars[i][0];
      const name = sessionOf(t).replace(' session', '');
      if (name === 'Off-session') { curBox = null; continue; }
      if (curBox && curBox.name === name && t - curBox.t1 <= tfMin() * MIN) curBox.t1 = t;
      else boxes.push((curBox = { name, t0: t, t1: t }));
    }
    const sig = boxes.map((b) => `${b.name}${b.t0}-${b.t1}`).join('|');
    if (sig === sessSignature) return;
    sessSignature = sig;
    chart.removeOverlay({ groupId: 'sess' });
    for (const b of boxes) {
      chart.createOverlay({
        name: 'sessionBox', groupId: 'sess', lock: true, zLevel: -2, extendData: b.name,
        points: [{ timestamp: b.t0, value: 0 }, { timestamp: b.t1, value: 0 }],
      });
    }
  }

  // ---------- Higher-timeframe candles (built from 1-minute data, no lookahead) ----------
  const htfCache = new Map(); // tf -> { src, upto, size, list }
  function htfBars(tf) {
    const size = TF[tf] * MIN;
    let c = htfCache.get(tf);
    if (!c || c.src !== m1 || c.upto > cursor) c = { src: m1, upto: -1, size, list: [] };
    for (let i = c.upto + 1; i <= cursor; i++) {
      const r = m1[i];
      const bt = candleStart(r[0], size);
      const last = c.list[c.list.length - 1];
      if (last && last[0] === bt) {
        if (r[2] > last[2]) last[2] = r[2];
        if (r[3] < last[3]) last[3] = r[3];
        last[4] = r[4];
      } else c.list.push([bt, r[1], r[2], r[3], r[4]]);
    }
    c.upto = cursor;
    htfCache.set(tf, c);
    return c.list;
  }
  // Is the newest HTF candle finished at the current replay time?
  function htfLastClosed(list, size) {
    const last = list[list.length - 1];
    if (!last) return false;
    const nowT = m1[cursor][0] + MIN;
    return nowT >= last[0] + size;
  }

  // ---------- Higher-timeframe bias ----------
  // For each timeframe, read structure on CLOSED candles (BOS/CHoCH rule, swing length 5):
  //   Bullish / Bearish = direction of the last break of structure,
  //   Ranging = no break for a long while, or the last breaks flip back and forth.
  // Premium / Discount = where price sits in the current dealing range (above / below its 50%).
  const BIAS_TFS = ['15m', '1h', '4h', '1D'];
  function biasFor(tf) {
    const size = TF[tf] * MIN;
    let list = htfBars(tf);
    if (!htfLastClosed(list, size)) list = list.slice(0, -1);
    const len = 5;
    if (list.length < len * 4) return { tf, label: 'Not enough data', cls: 'flat' };
    const breaks = findStructure(list.slice(-600), len);
    const last = breaks[breaks.length - 1];
    const price = m1[cursor][4];
    if (!last) return { tf, label: 'Ranging', cls: 'flat', detail: 'No break of structure yet' };
    const lastIdx = list.length - 1;
    const sinceIdx = list.findIndex((b) => b[0] >= last.t1);
    const barsSince = lastIdx - sinceIdx;
    const recent = breaks.slice(-3);
    const choppy = recent.length === 3 && recent[0].kind !== recent[1].kind && recent[1].kind !== recent[2].kind
      && list.findIndex((b) => b[0] >= recent[0].t1) >= lastIdx - len * 6;
    // Dealing range: from the swing that was broken to now.
    let hi = -Infinity, lo = Infinity;
    for (const b of list) if (b[0] >= last.t0) { if (b[2] > hi) hi = b[2]; if (b[3] < lo) lo = b[3]; }
    if (price > hi) hi = price;
    if (price < lo) lo = price;
    const pos = hi > lo ? (price - lo) / (hi - lo) : 0.5;
    const zone = pos >= 0.5 ? 'Premium' : 'Discount';
    const pct = Math.round(pos * 100);
    const detail = `Last: ${last.type} ${last.kind === 'bull' ? 'up' : 'down'} through ${last.price.toFixed(2)}, ${barsSince} candle${barsSince === 1 ? '' : 's'} ago · range ${lo.toFixed(2)}–${hi.toFixed(2)}, price at ${pct}%`;
    if (barsSince > len * 4 || choppy) {
      return { tf, label: 'Ranging', cls: 'flat', zone, pct, detail: (choppy ? 'Breaks flipping both ways. ' : 'No break for a while. ') + detail };
    }
    const bull = last.kind === 'bull';
    return {
      tf, label: (bull ? 'Bullish' : 'Bearish') + (last.type === 'CHoCH' ? ' (new)' : ''),
      cls: bull ? 'bull' : 'bear', zone, pct, detail,
    };
  }

  let biasSignature = '';
  function updateBias(force) {
    if (force) biasSignature = '';
    const box = $('#biasBox');
    if (!state.settings.bias || cursor < 0) { box.classList.add('hidden'); biasSignature = ''; return; }
    box.classList.remove('hidden');
    const chosen = state.settings.biasTfs || BIAS_TFS;
    const rows = BIAS_TFS.filter((tf) => chosen.includes(tf) && TF[tf] >= tfMin()).map(biasFor);
    const sig = rows.map((r) => `${r.tf}${r.label}${r.zone}`).join('|');
    if (sig === biasSignature) return;
    biasSignature = sig;
    box.innerHTML = rows.length ? rows.map((r) => `
      <div class="brow" title="${esc(r.detail || '')}">
        <span class="btf">${r.tf.toUpperCase()}</span>
        <b class="${r.cls}">${r.label}</b>
        ${r.zone ? `<span class="bzone ${r.zone === 'Premium' ? 'prem' : 'disc'}">${r.zone}</span>` : ''}
      </div>`).join('') : '<div class="brow"><span class="btf">Trend</span><b class="flat">Tick a timeframe in Indicators</b></div>';
  }

  // ---------- HTF candles on the right ----------
  // Previous and current (still forming) candle of a higher timeframe, drawn in the
  // empty space right of the last candle, with the time left until it closes.
  kc.registerOverlay({
    name: 'htfCandles',
    totalStep: 2,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ overlay, coordinates, bounding, yAxis }) => {
      if (!coordinates.length || !yAxis) return [];
      const d = overlay.extendData;
      if (!d || !d.candles.length) return [];
      const y = (v) => yAxis.convertToPixel(v);
      const bodyW = 14, gap = 12;
      let x = Math.min(coordinates[0].x + 46, bounding.width - (bodyW + gap) * d.candles.length - 8);
      const figs = [];
      d.candles.forEach((c, i) => {
        const up = c[4] >= c[1];
        const col = up ? '#089981' : '#f23645';
        const cx = x + bodyW / 2;
        const yo = y(c[1]), yc = y(c[4]);
        figs.push({ type: 'line', ignoreEvent: true, attrs: { coordinates: [{ x: cx, y: y(c[2]) }, { x: cx, y: y(c[3]) }] }, styles: { color: col, size: 1 } });
        figs.push({
          type: 'rect', ignoreEvent: true,
          attrs: { x, y: Math.min(yo, yc), width: bodyW, height: Math.max(1, Math.abs(yc - yo)) },
          styles: { style: i === d.candles.length - 1 ? 'stroke_fill' : 'fill', color: hexA(col, i === d.candles.length - 1 ? 0.35 : 0.9), borderColor: col, borderSize: 1 },
        });
        x += bodyW + gap;
      });
      // Previous candle's high and low, extended across both candles (ICT "candle range").
      const prev = d.candles.length > 1 ? d.candles[0] : null;
      const x0 = Math.min(coordinates[0].x + 46, bounding.width - (bodyW + gap) * d.candles.length - 8) - 4;
      if (prev) {
        for (const v of [prev[2], prev[3]]) {
          figs.push({ type: 'line', ignoreEvent: true, attrs: { coordinates: [{ x: x0, y: y(v) }, { x: x - gap + 4, y: y(v) }] }, styles: { color: '#787b86', size: 1, style: 'dashed', dashedValue: [2, 2] } });
        }
      }
      const top = Math.min(...d.candles.map((c) => y(c[2])));
      figs.push({
        type: 'text', ignoreEvent: true,
        attrs: { x: x0 + 4, y: top - 6, text: `${d.tf.toUpperCase()} · ${d.left}`, align: 'left', baseline: 'bottom' },
        styles: { color: '#9598a1', size: 10, backgroundColor: 'transparent', paddingLeft: 0, paddingRight: 0, paddingTop: 0, paddingBottom: 0 },
      });
      return figs;
    },
  });

  function fmtLeft(ms) {
    const m = Math.max(0, Math.round(ms / MIN));
    if (m >= 1440) return `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h left`;
    if (m >= 60) return `${Math.floor(m / 60)}h ${m % 60}m left`;
    return `${m}m left`;
  }
  function updateHtfCandles() {
    chart.removeOverlay({ groupId: 'htfc' });
    const s = state.settings;
    const on = s.htfC && cursor >= 0 && bars.length && TF[s.htfTf] > tfMin();
    chart.setOffsetRightDistance(on ? 190 : 140);
    if (!on) return;
    const size = TF[s.htfTf] * MIN;
    const list = htfBars(s.htfTf);
    if (!list.length) return;
    const closed = htfLastClosed(list, size);
    const candles = list.slice(-2);
    const curC = candles[candles.length - 1];
    const left = closed ? 'closed' : fmtLeft(curC[0] + size - (m1[cursor][0] + MIN));
    const lastBar = bars[bars.length - 1];
    chart.createOverlay({
      name: 'htfCandles', groupId: 'htfc', lock: true,
      extendData: { tf: s.htfTf, candles: candles.map((c) => c.slice()), left },
      points: [{ timestamp: lastBar[0], value: lastBar[4] }],
    });
  }

  // ---------- Economic news ----------
  // Scheduled release times (known in advance), drawn as thin lines at the candle they fall in.
  const GN = window.GRNews;
  GN.registerOverlay(kc);
  let newsSig = '';
  const newsEvents = () => (state.settings.news ? GN.filter(GN.all(), { minImpact: state.settings.newsImpact, cur: state.settings.newsCur }) : []);
  function updateNews(force) {
    if (force) newsSig = '';
    if (!state.settings.news || !bars.length) {
      if (newsSig !== 'off') { GN.clear(chart); newsSig = 'off'; }
      return;
    }
    // The visible history plus the current candle (upcoming news shows in the tooltip and the trade panel).
    const size = tfMin() * MIN;
    newsSig = GN.draw(chart, newsEvents(), { from: bars[0][0], to: bars[bars.length - 1][0] + size, snap: bucket, last: newsSig });
  }
  GN.attachTooltip(chart, document.getElementById('chart').parentElement, newsEvents,
    (ts) => [ts, candleStart(ts + 1, tfMin() * MIN) + tfMin() * MIN], (t) => fmtTime(t));

  function updateContext(force) {
    updateNews(force);
    updateHtfObs(force);
    updateSessions(force);
    updateBias(force);
    updateHtfCandles();
  }

  function applyIndicators() {
    chart.removeIndicator('vol_pane');
    chart.removeIndicator('candle_pane', 'EMA');
    if (state.settings.vol) chart.createIndicator('VOL', false, { id: 'vol_pane', height: 90 });
    if (state.settings.ema) chart.createIndicator({ name: 'EMA', calcParams: [50, 200] }, true, { id: 'candle_pane' });
    $('#btnVol').classList.toggle('on', state.settings.vol);
    $('#btnEma').classList.toggle('on', state.settings.ema);
  }

  // ---------- Drawings (saved by timestamp + price, so they survive timeframe changes) ----------
  let selectedId = null;
  let suppressRemoved = false;
  const overlayMode = () => (state.settings.magnet ? 'weak_magnet' : 'normal');

  const isPosition = (name) => name === 'longPosition' || name === 'shortPosition';
  // Index of the last bar at or before time t.
  function barIndexAt(t) {
    let lo = 0, hi = bars.length - 1, ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (bars[mid][0] <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }
  // A point placed right of the last candle has no timestamp; work one out from its bar index.
  function pointTime(p) {
    if (p.timestamp != null) return p.timestamp;
    if (p.dataIndex == null || !bars.length) return null;
    const last = bars.length - 1;
    return bars[last][0] + Math.round(p.dataIndex - last) * tfMin() * MIN;
  }

  function storeOverlay(o) {
    if (isPosition(o.name)) {
      const right = o.points[3];
      const p0 = o.points[0];
      const i0 = p0.dataIndex ?? (p0.timestamp != null ? barIndexAt(p0.timestamp) : NaN);
      const raw = right ? Math.round(right.dataIndex - i0) : NaN;
      const w = isFinite(raw) ? Math.max(2, raw) : o.extendData?.w || 40;
      state.drawings[o.id] = {
        name: o.name,
        points: o.points.slice(0, 3).map((p) => ({ timestamp: pointTime(p), value: p.value })),
        extendData: { w },
      };
    } else {
      state.drawings[o.id] = {
        name: o.name,
        points: o.points.map((p) => ({ timestamp: pointTime(p), value: p.value })),
        extendData: o.extendData ?? null,
      };
    }
    save();
  }
  const drawingCallbacks = {
    onDrawEnd: (e) => { storeOverlay(e.overlay); setTool('cursor'); return false; },
    onPressedMoveEnd: (e) => { storeOverlay(e.overlay); return false; },
    onRemoved: (e) => {
      if (!suppressRemoved && state.drawings[e.overlay.id]) { delete state.drawings[e.overlay.id]; save(); }
      return false;
    },
    onSelected: (e) => { selectedId = e.overlay.id; return false; },
    onDeselected: (e) => { if (selectedId === e.overlay.id) selectedId = null; return false; },
    onRightClick: (e) => { chart.removeOverlay(e.overlay.id); return true; },
  };

  function restoreOverlays() {
    suppressRemoved = true;
    chart.removeOverlay({ groupId: 'drawing' });
    chart.removeOverlay({ groupId: 'trade' });
    suppressRemoved = false;
    for (const [id, d] of Object.entries(state.drawings)) {
      let points = d.points;
      if (isPosition(d.name)) {
        const w = d.extendData?.w || 40;
        points = [...d.points.slice(0, 3), { dataIndex: barIndexAt(d.points[0].timestamp) + w, value: d.points[0].value }];
      }
      chart.createOverlay({
        id, name: d.name, groupId: 'drawing', points, extendData: d.extendData,
        mode: overlayMode(), visible: !state.settings.hide, ...drawingCallbacks,
      });
    }
    drawPositionLines();
  }

  // Drawing shortcuts: R rectangle, T text note, L long position, S short position.
  const TOOL_KEYS = { r: 'zone', t: 'simpleAnnotation', l: 'longPosition', s: 'shortPosition' };
  function setTool(name) {
    document.querySelectorAll('#tools [data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === name));
    if (name === 'cursor') return;
    if (bars.length === 0) { toast('Start a replay first.'); return setTool('cursor'); }
    let extendData;
    if (name === 'simpleAnnotation') {
      extendData = prompt('Note text:');
      if (!extendData) return setTool('cursor');
    }
    if (state.settings.hide) toggleHide();
    if (name === 'longPosition' || name === 'shortPosition') return placePosition(name);
    chart.createOverlay({ name, groupId: 'drawing', extendData, mode: overlayMode(), ...drawingCallbacks });
  }

  function toggleHide() {
    state.settings.hide = !state.settings.hide;
    chart.overrideOverlay({ groupId: 'drawing', visible: !state.settings.hide });
    $('#btnHide').classList.toggle('on', state.settings.hide);
    drawTradeMarks();
    save();
  }

  // ---------- Practice trading ----------
  const cur = () => (cursor >= 0 ? m1[cursor] : null);
  const spread = () => Number(state.settings.spread) || 0;
  const openTrade = () => state.trades.find((t) => own(t) && t.exit == null);

  // ---------- Practice account ----------
  // XAUUSD: 1 standard lot = 100 oz, so a 1-point ($1) move = $100 per lot.
  // Each trade risks `riskPct` of the current balance: lots = risk $ / (stop points x $100),
  // rounded down to 0.01 lot (min 0.01), like a broker would.
  const USD_PER_POINT_PER_LOT = 100;
  // Balance of the active practice account (chart page and terminal trades together).
  const startBal = () => (acctNow() ? acctNow().start : Number(state.settings.balStart) || 0);
  const balance = () => (acctNow() ? GA.balanceOf(acctNow(), state.trades) : startBal());
  function sizeFor(slPts) {
    const want = (balance() * (Number(state.settings.riskPct) || 0)) / 100;
    const lots = Math.max(0.01, Math.floor((want / (slPts * USD_PER_POINT_PER_LOT)) * 100 + 1e-9) / 100);
    return { lots, riskUsd: +(lots * slPts * USD_PER_POINT_PER_LOT).toFixed(2) };
  }
  const usd = (v, sign = false) => (sign && v >= 0 ? '+' : v < 0 ? '−' : '') + '$' + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  function fillAcctPick() {
    const sel = $('#acctPick');
    if (!sel || !accounts || document.activeElement === sel) return;
    const html = accounts.list.map((a) => `<option value="${esc(a.id)}"${a.id === accounts.active ? ' selected' : ''}>${esc(a.name)}${a.status === 'failed' ? ' (failed)' : a.status === 'passed' ? ' (passed)' : ''} · 1:${a.lev}</option>`).join('');
    if (sel.innerHTML !== html) sel.innerHTML = html;
  }
  function updateAccountUi() {
    const bal = balance();
    const start = startBal();
    fillAcctPick();
    $('#balNow').textContent = usd(bal);
    $('#balNow').className = bal > start ? 'up' : bal < start ? 'down' : '';
    const sl = Number(state.settings.sl);
    if (sl > 0) {
      const { lots, riskUsd } = sizeFor(sl);
      $('#riskHint').textContent = `Next trade: ${lots.toFixed(2)} lots, risking ${usd(riskUsd)} on a ${sl}-point stop. 1 lot = $100 per point. TP 0 = no target.`;
    } else $('#riskHint').textContent = 'Set a stop loss to see the lot size.';
  }

  function updateQuote() {
    const r = cur();
    if (!r) return;
    $('#bid').textContent = fmtP(r[4]);
    $('#ask').textContent = fmtP(r[4] + spread());
    $('#spreadLbl').textContent = spread().toFixed(2);
    $('#rtime').textContent = (live ? 'Latest · ' : 'Replay · ') + fmtTime(r[0] + MIN);
    updatePosBox();
    updateAccountUi();
  }

  function placeOrder(side) {
    const r = cur();
    if (!r) return toast('Start a replay first.');
    if (live) return toast('Trades are for practice in replay: pick a date below and press "Start here".', 4000);
    if (openTrade()) return toast('Close the open trade first.');
    if (acctNow() && acctNow().status === 'failed') return toast('This account failed its rules in the terminal. Pick another account or reset it there.', 4500);
    const slPts = Number(state.settings.sl);
    const tpPts = Number(state.settings.tp) || 0;
    if (!(slPts > 0)) return toast('Set a stop loss above 0 points.');
    const entry = side === 'buy' ? r[4] + spread() : r[4];
    const t = {
      id: Date.now(), side, entryTime: r[0] + MIN, entry,
      sl: side === 'buy' ? entry - slPts : entry + slPts,
      tp: tpPts ? (side === 'buy' ? entry + tpPts : entry - tpPts) : null,
      slPts, exit: null, exitTime: null, reason: null, pts: null, r: null, tf: state.settings.tf,
      tags: [...draft.tags], note: draft.note.trim(),
      session: sessionOf(r[0] + MIN), acct: acctNow() ? acctNow().id : undefined,
      ...sizeFor(slPts),
    };
    state.trades.push(t);
    draft = { tags: [], note: '' };
    renderTags();
    updatePosBox();
    drawPositionLines();
    renderLog();
    save();
  }

  function closeTrade(t, price, time, reason) {
    t.exit = price;
    t.exitTime = time;
    t.reason = reason;
    t.pts = +(t.side === 'buy' ? price - t.entry : t.entry - price).toFixed(2);
    t.r = +(t.pts / t.slPts).toFixed(2);
    if (t.lots) t.pnlUsd = +(t.pts * t.lots * USD_PER_POINT_PER_LOT).toFixed(2);
    // The stop/target fill caps the excursion (the bar may have run past it).
    if (reason === 'Stop loss') t.mae = Math.min(t.mae ?? t.slPts, t.slPts);
    if (reason === 'Take profit' && t.tp != null) t.mfe = Math.min(t.mfe ?? 0, Math.abs(t.tp - t.entry));
    t.durationMin = Math.round((time - t.entryTime) / MIN);
    drawPositionLines();
    updatePosBox();
    renderTags();
    renderLog();
    save();
    toast(`${reason}: ${t.pts >= 0 ? '+' : ''}${t.pts.toFixed(2)} pts (${t.r >= 0 ? '+' : ''}${t.r}R)`);
  }

  // Check the open trade against each new 1-minute bar. If stop and target are both
  // inside the same minute, assume the stop was hit first (the conservative choice).
  // Best and worst move while the trade was open, in points (max favourable /
  // max adverse excursion). Shows in the review page: how far winners ran and how
  // close losers came to working.
  function trackExcursion(t, r) {
    const [, , h, l] = r;
    const s = t.side === 'buy' ? 0 : spread();
    const fav = t.side === 'buy' ? h - t.entry : t.entry - (l + s);
    const adv = t.side === 'buy' ? t.entry - l : (h + s) - t.entry;
    t.mfe = +Math.max(t.mfe || 0, fav).toFixed(2);
    t.mae = +Math.max(t.mae || 0, adv).toFixed(2);
  }
  function recomputeExcursion(t, untilT) {
    t.mfe = 0; t.mae = 0;
    for (let i = indexBefore(t.entryTime) + 1; i < m1.length && m1[i][0] < untilT; i++) trackExcursion(t, m1[i]);
  }

  function checkPosition(r) {
    const t = openTrade();
    if (!t) return;
    const [ts, o, h, l] = r;
    const end = ts + MIN;
    trackExcursion(t, r);
    if (t.side === 'buy') {
      if (l <= t.sl) return closeTrade(t, o < t.sl ? o : t.sl, end, 'Stop loss');
      if (t.tp != null && h >= t.tp) return closeTrade(t, o > t.tp ? o : t.tp, end, 'Take profit');
    } else {
      const s = spread();
      if (h + s >= t.sl) return closeTrade(t, o + s > t.sl ? o + s : t.sl, end, 'Stop loss');
      if (t.tp != null && l + s <= t.tp) return closeTrade(t, o + s < t.tp ? o + s : t.tp, end, 'Take profit');
    }
  }

  function closeAtMarket() {
    const t = openTrade();
    const r = cur();
    if (!t || !r) return;
    if (live) return toast('This trade lives in your replay. Press "Resume replay" to manage it.', 4000);
    closeTrade(t, t.side === 'buy' ? r[4] : r[4] + spread(), r[0] + MIN, 'Manual close');
  }

  function drawPositionLines() {
    chart.removeOverlay({ groupId: 'trade' });
    const t = openTrade();
    if (!t || live) return;
    const line = (value, color, style) => chart.createOverlay({
      name: 'horizontalStraightLine', groupId: 'trade', lock: true,
      points: [{ timestamp: t.entryTime - MIN, value }],
      styles: { line: { color, style, size: 1, dashedValue: [4, 4] } },
    });
    line(t.entry, '#2962ff', 'solid');
    line(t.sl, '#f23645', 'dashed');
    if (t.tp != null) line(t.tp, '#089981', 'dashed');
  }

  function updatePosBox() {
    const t = openTrade();
    const r = cur();
    $('#posBox').classList.toggle('hidden', !t || live);
    if (!t || !r || live) return;
    const price = t.side === 'buy' ? r[4] : r[4] + spread();
    const pts = t.side === 'buy' ? price - t.entry : t.entry - price;
    $('#posSide').textContent = `${t.side === 'buy' ? 'Long' : 'Short'} @ ${fmtP(t.entry)}`;
    $('#posSide').className = t.side === 'buy' ? 'up' : 'down';
    const money = t.lots ? ` · ${usd(pts * t.lots * USD_PER_POINT_PER_LOT, true)}` : '';
    $('#posPnl').textContent = `${pts >= 0 ? '+' : ''}${pts.toFixed(2)} pts (${(pts / t.slPts).toFixed(2)}R)${money}`;
    $('#posPnl').className = pts >= 0 ? 'up' : 'down';
    $('#posInfo').textContent = `SL ${fmtP(t.sl)} · TP ${t.tp == null ? 'none' : fmtP(t.tp)}${t.lots ? ` · ${t.lots.toFixed(2)} lots, risk ${usd(t.riskUsd)}` : ''}`;
  }

  // ---------- Trade tags ----------
  // Tick what the setup had before pressing Buy/Sell. While a trade is open the chips
  // edit that trade; click a closed trade in the log to edit its tags afterwards.
  // The session (Asia / London / NY kill zone, New York time) is tagged automatically.
  const TAG_GROUPS = [
    ['Liquidity swept', ['Asia H/L', 'London H/L', 'PDH/PDL', 'PWH/PWL', 'EQH/EQL', 'Swing H/L']],
    ['Confluence', ['OB', 'FVG entry', 'BOS/CHoCH', 'HTF bias', 'Failed breakout']],
    ['Grade', ['A+', 'A', 'B']],
  ];
  const GRADES = TAG_GROUPS[2][1];
  let draft = { tags: [], note: '' };
  let editingId = null;
  let filterTag = null;
  const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function sessionOf(t) {
    const local = t + nyOffset(t);
    const hour = Math.floor((((local % DAY) + DAY) % DAY) / HOUR);
    for (const [name, h0, h1] of SESSIONS) if (hour >= h0 && hour < h1) return `${name} session`;
    return 'Off-session';
  }
  const allTags = (t) => [...(t.tags || []), sessionOf(t.entryTime)];

  function tagTarget() {
    if (editingId != null) {
      const t = state.trades.find((x) => x.id === editingId);
      if (t) return { obj: t, kind: 'closed' };
      editingId = null;
    }
    const o = openTrade();
    if (o) return { obj: o, kind: 'open' };
    return { obj: draft, kind: 'next' };
  }

  function renderTags() {
    const { obj, kind } = tagTarget();
    obj.tags = obj.tags || [];
    $('#tagTitle').textContent = kind === 'next' ? 'Tags for next trade'
      : kind === 'open' ? 'Tags for open trade'
      : `Editing trade · ${fmtTime(obj.entryTime).replace(/^\w+, /, '')}`;
    $('#tagDone').classList.toggle('hidden', kind !== 'closed');
    $('#tagBox').classList.toggle('editing', kind === 'closed');
    const groups = [...TAG_GROUPS, ['My tags', state.settings.customTags || []]];
    $('#tags').innerHTML = groups.filter(([, list]) => list.length).map(([g, list]) => `
      <div class="taggroup"><span>${esc(g)}</span><div>${list.map((tag) => `
        <button class="chip${obj.tags.includes(tag) ? ' on' : ''}" data-tag="${esc(tag)}">${esc(tag)}${
          g === 'My tags' ? `<i data-del="${esc(tag)}" title="Remove this tag from the list">×</i>` : ''}</button>`).join('')}
      </div></div>`).join('');
    if (document.activeElement !== $('#tagNote')) $('#tagNote').value = obj.note || '';
  }

  function toggleTag(tag) {
    const { obj } = tagTarget();
    obj.tags = obj.tags || [];
    if (obj.tags.includes(tag)) obj.tags = obj.tags.filter((x) => x !== tag);
    else {
      if (GRADES.includes(tag)) obj.tags = obj.tags.filter((x) => !GRADES.includes(x));
      obj.tags.push(tag);
    }
    renderTags();
    renderLog();
    save();
  }

  function statsOf(list) {
    const wins = list.filter((t) => t.pts > 0);
    const totR = list.reduce((a, t) => a + (t.r || 0), 0);
    const totP = list.reduce((a, t) => a + t.pts, 0);
    const grossW = wins.reduce((a, t) => a + t.pts, 0);
    const grossL = list.filter((t) => t.pts < 0).reduce((a, t) => a - t.pts, 0);
    const totUsd = list.reduce((a, t) => a + (t.pnlUsd || 0), 0);
    return {
      n: list.length, totR, totP, totUsd,
      win: list.length ? Math.round((wins.length / list.length) * 100) : null,
      avgR: list.length ? totR / list.length : null,
      pf: grossL ? grossW / grossL : list.length && grossW ? Infinity : null,
    };
  }
  const sgn = (v, d = 2) => (v >= 0 ? '+' : '') + v.toFixed(d);

  function renderLog() {
    drawTradeMarks();
    // This page's trades on the active account (terminal trades are in the terminal's History).
    const closed = state.trades.filter((t) => own(t) && t.exit != null && (!acctNow() || GA.acctOf(t) === acctNow().id));
    if (filterTag && !closed.some((t) => allTags(t).includes(filterTag))) filterTag = null;
    const done = filterTag ? closed.filter((t) => allTags(t).includes(filterTag)) : closed;
    const st = statsOf(done);
    const stat = (label, val, cls = '') => `<div><span>${label}</span><b class="${cls}">${val}</b></div>`;
    $('#statsTitle').textContent = filterTag ? `Results · ${filterTag}` : 'Results';
    $('#stats').innerHTML =
      stat('Trades', st.n) +
      stat('Win rate', st.win == null ? '—' : st.win + '%') +
      stat('Profit factor', st.pf == null ? '—' : st.pf === Infinity ? '∞' : st.pf.toFixed(2)) +
      stat('Total R', sgn(st.totR), st.totR >= 0 ? 'up' : 'down') +
      stat('Avg R', st.avgR == null ? '—' : st.avgR.toFixed(2)) +
      stat('Points', sgn(st.totP), st.totP >= 0 ? 'up' : 'down') +
      stat('Net P&L', usd(st.totUsd, true), st.totUsd >= 0 ? 'up' : 'down') +
      stat('Balance', usd(balance()), balance() >= startBal() ? 'up' : 'down') +
      stat('Return', `${sgn((balance() / (startBal() || 1) - 1) * 100, 1)}%`, balance() >= startBal() ? 'up' : 'down');
    updateAccountUi();

    // Stats by tag (over every closed trade; click a row to filter).
    const byTag = new Map();
    for (const t of closed) for (const tag of allTags(t)) {
      if (!byTag.has(tag)) byTag.set(tag, []);
      byTag.get(tag).push(t);
    }
    $('#btnShowAll').classList.toggle('hidden', !filterTag);
    if (!byTag.size) {
      $('#byTag').innerHTML = '<div class="empty">Tag your trades to see which setups work.</div>';
    } else {
      const rows = [...byTag].map(([tag, list]) => [tag, statsOf(list)])
        .sort((a, b) => b[1].n - a[1].n || b[1].totR - a[1].totR)
        .map(([tag, x]) => `
          <tr data-filter="${esc(tag)}" class="${tag === filterTag ? 'sel' : ''}">
            <td>${esc(tag)}</td><td>${x.n}</td><td>${x.win}%</td>
            <td class="${x.avgR >= 0 ? 'up' : 'down'}">${sgn(x.avgR)}</td>
            <td class="${x.totR >= 0 ? 'up' : 'down'}">${sgn(x.totR, 1)}</td>
          </tr>`).join('');
      $('#byTag').innerHTML = `<table><thead><tr><th>Tag</th><th>Trades</th><th>Win</th><th>Avg R</th><th>Total R</th></tr></thead><tbody>${rows}</tbody></table>
        <div class="hint">${closed.length < 30 ? `Only ${closed.length} trade${closed.length === 1 ? '' : 's'} so far: treat these numbers as noise until each tag has 30+.` : 'Click a tag to filter the results and log.'}</div>`;
    }

    if (!done.length) {
      $('#log').innerHTML = '<div class="empty">No closed trades yet. Press Buy or Sell during a replay.</div>';
      return;
    }
    const rows = done.slice().reverse().map((t) => `
      <tr data-id="${t.id}" class="${t.id === editingId ? 'sel' : ''}" title="${esc(t.reason)} · exit ${fmtTime(t.exitTime)}${t.note ? '\n' + esc(t.note) : ''}\nClick to edit tags">
        <td class="${t.side === 'buy' ? 'up' : 'down'}">${t.side === 'buy' ? 'Long' : 'Short'}</td>
        <td>${fmtTime(t.entryTime).replace(/^\w+, /, '')}</td>
        <td>${fmtP(t.entry)}</td>
        <td class="${t.pts >= 0 ? 'up' : 'down'}">${t.r >= 0 ? '+' : ''}${t.r}R${t.pnlUsd != null ? `<br><small>${usd(t.pnlUsd, true)}</small>` : ''}</td>
      </tr>
      <tr data-id="${t.id}" class="tagrow${t.id === editingId ? ' sel' : ''}"><td colspan="4">${
        (t.tags || []).length ? t.tags.map(esc).join(' · ') : '<i>no tags</i>'}${t.note ? ` — ${esc(t.note)}` : ''}</td></tr>`).join('');
    $('#log').innerHTML = `<table><thead><tr><th>Side</th><th>Entry time</th><th>Price</th><th>R</th></tr></thead><tbody>${rows}</tbody></table>`;
  }

  function exportCsv() {
    const done = state.trades.filter((t) => own(t) && t.exit != null);
    if (!done.length) return toast('No closed trades to export.');
    const head = 'side,timeframe,entry_time,entry,stop,target,exit_time,exit,reason,points,R,lots,risk_usd,pnl_usd,session,tags,note';
    const iso = (ms) => new Date(ms).toISOString();
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = done.map((t) => [t.side, t.tf, iso(t.entryTime), t.entry, t.sl, t.tp ?? '', iso(t.exitTime), t.exit, t.reason, t.pts, t.r, t.lots ?? '', t.riskUsd ?? '', t.pnlUsd ?? '',
      q(sessionOf(t.entryTime)), q((t.tags || []).join('; ')), q(t.note)].join(','));
    const blob = new Blob([[head, ...lines].join('\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `gold-replay-trades-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  // ---------- UI wiring ----------
  function buildTfButtons() {
    $('#tfs').innerHTML = Object.keys(TF).map((k) => `<button class="tb" data-tf="${k}">${k}</button>`).join('');
    $('#tfs').addEventListener('click', (e) => {
      const k = e.target.dataset.tf;
      if (!k) return;
      state.settings.tf = k;
      markTf();
      save();
      if (cursor >= 0) rebuild();
    });
  }
  const markTf = () => document.querySelectorAll('#tfs [data-tf]').forEach((b) => b.classList.toggle('active', b.dataset.tf === state.settings.tf));

  // ---------- Past trades on the chart ----------
  // Closed trades are drawn as a line from entry to exit (green = win, red = loss) with
  // the result in R. Only trades that closed before the current replay time are shown.
  kc.registerOverlay({
    name: 'tradeMark',
    totalStep: 3,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ overlay, coordinates }) => {
      if (coordinates.length < 2) return [];
      const d = overlay.extendData || {};
      const [a, b] = coordinates;
      const col = d.r > 0 ? '#26a69a' : d.r < 0 ? '#ef5350' : '#9598a1';
      const t = (x, y, text, align, baseline, color = col) => ({
        type: 'text', ignoreEvent: true, attrs: { x, y, text, align, baseline },
        styles: { color, size: 10, weight: 'bold', backgroundColor: 'rgba(19, 23, 34, 0.85)', borderRadius: 2, paddingLeft: 3, paddingRight: 3, paddingTop: 1, paddingBottom: 1 },
      });
      return [
        { type: 'line', ignoreEvent: true, attrs: { coordinates: [a, b] }, styles: { color: col, size: 1, style: 'dashed', dashedValue: [3, 2] } },
        { type: 'circle', ignoreEvent: true, attrs: { x: a.x, y: a.y, r: 3 }, styles: { style: 'fill', color: d.long ? '#2962ff' : '#f23645' } },
        { type: 'circle', ignoreEvent: true, attrs: { x: b.x, y: b.y, r: 3 }, styles: { style: 'fill', color: col } },
        t(a.x - 5, a.y, d.long ? 'Long' : 'Short', 'right', 'middle', d.long ? '#8fb0ff' : '#ef9a9a'),
        t(b.x + 5, b.y, `${d.r > 0 ? '+' : ''}${d.r}R`, 'left', 'middle'),
      ];
    },
  });
  function drawTradeMarks() {
    chart.removeOverlay({ groupId: 'tmarks' });
    if (cursor < 0 || state.settings.hide || !bars.length) return;
    const nowT = m1[cursor][0] + MIN;
    const first = bars[0][0];
    for (const t of state.trades) {
      if (!own(t) || t.exit == null || t.exitTime > nowT || t.entryTime < first) continue;
      chart.createOverlay({
        name: 'tradeMark', groupId: 'tmarks', lock: true,
        extendData: { r: t.r, long: t.side === 'buy' },
        points: [{ timestamp: bucket(t.entryTime - MIN), value: t.entry }, { timestamp: bucket(t.exitTime - MIN), value: t.exit }],
      });
    }
  }

  // Another window (or the review page) changed the data: redraw everything from it.
  function onRemoteChange() {
    syncToggleUi();
    $('#btnMagnet').classList.toggle('on', state.settings.magnet);
    $('#btnHide').classList.toggle('on', state.settings.hide);
    for (const k of ['sl', 'tp', 'spread', 'riskPct', 'obLen', 'obShow', 'liqLen', 'liqShow', 'fvgMin', 'fvgShow', 'bosLen', 'bosShow', 'rangeLen', 'rangeK', 'rangeShow']) {
      const el = document.getElementById(k);
      if (el && document.activeElement !== el) el.value = state.settings[k];
    }
    $('#obMode').value = state.settings.obMode || 'live';
    if (cursor >= 0) { restoreOverlays(); redrawIndicators(); }
    renderTags();
    renderLog();
    updatePosBox();
    $('#saveStatus').textContent = 'Synced';
  }

  // ---------- Indicator presets ----------
  // Every indicator switch: [button, setting, extra controls shown only when on].
  const TOGGLES = [
    ['#btnVol', 'vol'], ['#btnEma', 'ema'], ['#btnOb', 'ob', '#obSet'], ['#btnFvg', 'fvg', '#fvgSet'],
    ['#btnLiq', 'liq', '#liqSet'], ['#btnKeyLv', 'keyLv'], ['#btnBos', 'bos', '#bosSet'],
    ['#btnRange', 'range', '#rangeSet'], ['#btnSess', 'sess'], ['#btnBias', 'bias', '#biasSet'], ['#btnHtfC', 'htfC'],
    ['#btnHtfOb', 'htfOb', '#htfObSet'], ['#btnNews', 'news', '#newsSet'],
  ];
  // Liquidity sweep -> order block -> FVG re-entry, with structure, sessions and HTF bias for context.
  const STRATEGY_DEFAULT = {
    vol: false, ema: false, ob: true, fvg: true, liq: true, keyLv: true, bos: true,
    range: false, sess: true, bias: true, htfC: true, htfOb: true, news: true,
  };
  const PRESETS = {
    strategy: () => ({ ...STRATEGY_DEFAULT, ...(state.settings.strategyPreset || {}) }),
    all: () => Object.fromEntries(TOGGLES.map(([, k]) => [k, true])),
    clean: () => Object.fromEntries(TOGGLES.map(([, k]) => [k, false])),
  };
  function updateIndCount() {
    const n = TOGGLES.filter(([, k]) => state.settings[k]).length;
    $('#indCount').textContent = `${n} on`;
  }
  function syncToggleUi() {
    updateIndCount();
    for (const cb of document.querySelectorAll('[data-biastf]')) cb.checked = (state.settings.biasTfs || BIAS_TFS).includes(cb.dataset.biastf);
    for (const cb of document.querySelectorAll('[data-htfob]')) cb.checked = (state.settings.htfObTfs || []).includes(cb.dataset.htfob);
    if (document.activeElement !== $('#htfObShow')) $('#htfObShow').value = state.settings.htfObShow;
    for (const [btn, key, extra] of TOGGLES) {
      $(btn).classList.toggle('on', !!state.settings[key]);
      if (extra) $(extra).classList.toggle('hidden', !state.settings[key]);
    }
  }
  function redrawIndicators() {
    applyIndicators();
    if (cursor < 0) return;
    updateOrderBlocks(true); updateLiquidity(true); updateFvgs(true);
    updateStructure(true); updateRanges(true); updateContext(true);
  }
  function applyPreset(name) {
    Object.assign(state.settings, PRESETS[name]());
    syncToggleUi();
    redrawIndicators();
    save();
    toast(name === 'strategy' ? 'My strategy indicators' : name === 'all' ? 'All indicators on' : 'Clean chart: all indicators off');
  }

  function bindInputs() {
    $('#btnPreset').addEventListener('click', () => applyPreset('strategy'));
    $('#presetMenu').addEventListener('change', () => {
      const v = $('#presetMenu').value;
      $('#presetMenu').value = '';
      if (v === 'save') {
        state.settings.strategyPreset = Object.fromEntries(TOGGLES.map(([, k]) => [k, !!state.settings[k]]));
        save();
        toast('Saved: "★ Strategy" now turns on exactly the indicators that are on now.', 3500);
      } else if (v === 'reset') {
        state.settings.strategyPreset = null;
        save();
        applyPreset('strategy');
      } else if (v) applyPreset(v);
    });

    const num = (id, key) => {
      const el = $(id);
      el.value = state.settings[key];
      el.addEventListener('change', () => { state.settings[key] = Number(el.value); updateQuote(); save(); });
    };
    num('#slPts', 'sl');
    num('#tpPts', 'tp');
    num('#spread', 'spread');
    num('#riskPct', 'riskPct');
    $('#riskPct').addEventListener('change', renderLog);
    $('#acctPick').addEventListener('change', (e) => {
      accounts.active = e.target.value;
      GA.save(accounts).catch(() => toast('Could not save: is the server running?'));
      renderLog();
    });

    $('#speed').value = String(state.settings.speed);
    $('#speed').addEventListener('change', () => {
      state.settings.speed = Number($('#speed').value);
      save();
      if (timer) { pause(); play(); }
    });
    $('#stepMode').value = state.settings.stepMode;
    $('#stepMode').addEventListener('change', () => { state.settings.stepMode = $('#stepMode').value; save(); });

    $('#tz').value = state.settings.tz;
    $('#tz').addEventListener('change', () => {
      const old = state.settings.tz;
      state.settings.tz = $('#tz').value;
      chart.setTimezone(state.settings.tz);
      const v = $('#startAt').value;
      if (v) $('#startAt').value = utcToInput(zonedToUtc(v, old), state.settings.tz);
      updateQuote();
      renderLog();
      save();
    });

    $('#btnStart').addEventListener('click', () => {
      state.settings.startInput = $('#startAt').value;
      startAt(zonedToUtc($('#startAt').value, state.settings.tz));
    });
    // Replay button: pick a candle on the chart instead of typing a date.
    // Click it, scroll the chart to the candle, then double-click that candle.
    let picking = false;
    const setPicking = (on) => {
      picking = on;
      $('#btnPick').classList.toggle('active', on);
      $('#btnPick').textContent = on ? '✕ Cancel' : '⏵ Replay';
      $('#chart').classList.toggle('picking', on);
      if (on) toast('Scroll the chart to a candle, then double-click it to start the replay there. Esc cancels.', 5000);
    };
    $('#btnPick').addEventListener('click', async () => {
      if (picking) return setPicking(false);
      if (!available.length) return toast('No data downloaded yet. Run "npm run fetch".');
      if (live) await ensureMonths();
      setPicking(true);
    });
    $('#chart').addEventListener('dblclick', (e) => {
      if (!picking) return;
      const r = $('#chart').getBoundingClientRect();
      const pt = chart.convertFromPixel([{ x: e.clientX - r.left, y: e.clientY - r.top }], { paneId: 'candle_pane' })[0];
      const b = pt && bars[Math.round(pt.dataIndex)];
      if (!b) return toast('Double-click on a candle.');
      setPicking(false);
      setTool('cursor');
      // Show everything up to and including the chosen candle.
      const end = b[0] + tfMin() * MIN;
      $('#startAt').value = utcToInput(b[0], state.settings.tz);
      state.settings.startInput = $('#startAt').value;
      startAt(end).then(() => toast(`Replay started after the ${fmtTime(b[0])} candle. Press Space to play.`));
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && picking) setPicking(false); });
    $('#btnPlay').addEventListener('click', () => {
      if (cursor < 0 || live) return toast('Pick a date below and press "Start here" to replay.');
      timer ? pause() : play();
    });
    $('#btnStep').addEventListener('click', () => { if (cursor >= 0 && !live) { pause(); step(); } });
    $('#btnBack').addEventListener('click', () => { if (cursor >= 0 && !live) stepBack(); });
    $('#btnLatest').addEventListener('click', () => goLatest());
    $('#btnResume').addEventListener('click', () => {
      if (state.settings.cursorTime) startAt(state.settings.cursorTime + 1, true);
    });
    $('#btnRefresh').addEventListener('click', () => refreshLatest(true));

    $('#tags').addEventListener('click', (e) => {
      const del = e.target.closest('[data-del]');
      if (del) {
        e.stopPropagation();
        state.settings.customTags = state.settings.customTags.filter((x) => x !== del.dataset.del);
        renderTags(); save();
        return;
      }
      const c = e.target.closest('[data-tag]');
      if (c) toggleTag(c.dataset.tag);
    });
    $('#tagNew').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const v = $('#tagNew').value.trim().slice(0, 24);
      if (!v) return;
      const builtIn = TAG_GROUPS.some(([, l]) => l.includes(v));
      if (!builtIn && !state.settings.customTags.includes(v)) state.settings.customTags.push(v);
      $('#tagNew').value = '';
      const { obj } = tagTarget();
      if (!(obj.tags || []).includes(v)) toggleTag(v); else renderTags();
      save();
    });
    $('#tagNote').addEventListener('input', () => {
      const { obj } = tagTarget();
      obj.note = $('#tagNote').value;
      renderLog();
      save();
    });
    $('#tagDone').addEventListener('click', () => { editingId = null; renderTags(); renderLog(); });
    $('#log').addEventListener('click', (e) => {
      const row = e.target.closest('tr[data-id]');
      if (!row) return;
      const id = Number(row.dataset.id);
      editingId = editingId === id ? null : id;
      renderTags();
      renderLog();
    });
    $('#byTag').addEventListener('click', (e) => {
      const row = e.target.closest('tr[data-filter]');
      if (!row) return;
      filterTag = filterTag === row.dataset.filter ? null : row.dataset.filter;
      renderLog();
    });
    $('#btnShowAll').addEventListener('click', () => { filterTag = null; renderLog(); });
    $('#btnBuy').addEventListener('click', () => placeOrder('buy'));
    $('#btnSell').addEventListener('click', () => placeOrder('sell'));
    $('#btnClose').addEventListener('click', closeAtMarket);
    $('#btnCsv').addEventListener('click', exportCsv);
    $('#btnClearLog').addEventListener('click', () => {
      if (!state.trades.some(own)) return;
      if (!confirm('Delete all trades from this log? Trades placed in the terminal are kept. This cannot be undone (export a CSV first if you want to keep them).')) return;
      state.trades = state.trades.filter((t) => !own(t));
      editingId = null;
      filterTag = null;
      drawPositionLines();
      renderTags();
      renderLog();
      updatePosBox();
      save();
    });

    $('#btnFibExt').classList.toggle('on', state.settings.fibExt);
    $('#btnFibExt').addEventListener('click', () => {
      state.settings.fibExt = !state.settings.fibExt;
      $('#btnFibExt').classList.toggle('on', state.settings.fibExt);
      if (cursor >= 0) restoreOverlays(); // redraw existing fibs
      save();
    });

    const obUi = () => {
      $('#btnOb').classList.toggle('on', state.settings.ob);
      $('#obSet').classList.toggle('hidden', !state.settings.ob);
    };
    obUi();
    $('#btnOb').addEventListener('click', () => { state.settings.ob = !state.settings.ob; obUi(); updateOrderBlocks(true); save(); });
    $('#obMode').value = state.settings.obMode || 'live';
    $('#obMode').addEventListener('change', () => { state.settings.obMode = $('#obMode').value; updateOrderBlocks(true); save(); });
    for (const [id, key] of [['#obLen', 'obLen'], ['#obShow', 'obShow']]) {
      $(id).value = state.settings[key];
      $(id).addEventListener('change', () => { state.settings[key] = Number($(id).value); updateOrderBlocks(true); save(); });
    }

    const liqUi = () => {
      $('#btnLiq').classList.toggle('on', state.settings.liq);
      $('#liqSet').classList.toggle('hidden', !state.settings.liq);
      $('#btnKeyLv').classList.toggle('on', state.settings.keyLv);
    };
    liqUi();
    $('#btnLiq').addEventListener('click', () => { state.settings.liq = !state.settings.liq; liqUi(); updateLiquidity(true); save(); });
    $('#btnKeyLv').addEventListener('click', () => { state.settings.keyLv = !state.settings.keyLv; liqUi(); updateLiquidity(true); save(); });
    for (const [id, key] of [['#liqLen', 'liqLen'], ['#liqShow', 'liqShow']]) {
      $(id).value = state.settings[key];
      $(id).addEventListener('change', () => { state.settings[key] = Number($(id).value); updateLiquidity(true); save(); });
    }

    const rangeUi = () => {
      $('#btnRange').classList.toggle('on', state.settings.range);
      $('#rangeSet').classList.toggle('hidden', !state.settings.range);
    };
    rangeUi();
    $('#btnRange').addEventListener('click', () => { state.settings.range = !state.settings.range; rangeUi(); updateRanges(true); save(); });
    for (const [id, key] of [['#rangeLen', 'rangeLen'], ['#rangeK', 'rangeK'], ['#rangeShow', 'rangeShow']]) {
      $(id).value = state.settings[key];
      $(id).addEventListener('change', () => { state.settings[key] = Number($(id).value); updateRanges(true); save(); });
    }

    const ctxUi = () => {
      $('#btnSess').classList.toggle('on', state.settings.sess);
      $('#btnBias').classList.toggle('on', state.settings.bias);
      $('#btnHtfC').classList.toggle('on', state.settings.htfC);
      $('#biasSet').classList.toggle('hidden', !state.settings.bias);
    };
    ctxUi();
    $('#htfTf').value = state.settings.htfTf;
    for (const [id, key] of [['#btnSess', 'sess'], ['#btnBias', 'bias'], ['#btnHtfC', 'htfC']]) {
      $(id).addEventListener('click', () => { state.settings[key] = !state.settings[key]; ctxUi(); if (cursor >= 0) updateContext(true); save(); });
    }
    // Economic news: on/off, impact level, currency.
    const newsUi = () => {
      $('#btnNews').classList.toggle('on', !!state.settings.news);
      $('#newsSet').classList.toggle('hidden', !state.settings.news);
    };
    newsUi();
    $('#btnNews').addEventListener('click', () => { state.settings.news = !state.settings.news; newsUi(); updateNews(true); updateIndCount(); save(); });
    for (const [id, key] of [['#newsImpact', 'newsImpact'], ['#newsCur', 'newsCur']]) {
      $(id).value = state.settings[key];
      $(id).addEventListener('change', () => { state.settings[key] = $(id).value; updateNews(true); save(); });
    }
    // Higher-timeframe order blocks: on/off, which timeframes, zones per side.
    const htfObUi = () => {
      $('#btnHtfOb').classList.toggle('on', !!state.settings.htfOb);
      $('#htfObSet').classList.toggle('hidden', !state.settings.htfOb);
    };
    htfObUi();
    $('#btnHtfOb').addEventListener('click', () => { state.settings.htfOb = !state.settings.htfOb; htfObUi(); updateHtfObs(true); save(); });
    for (const cb of document.querySelectorAll('[data-htfob]')) {
      cb.checked = (state.settings.htfObTfs || []).includes(cb.dataset.htfob);
      cb.addEventListener('change', () => {
        state.settings.htfObTfs = [...document.querySelectorAll('[data-htfob]')].filter((x) => x.checked).map((x) => x.dataset.htfob);
        updateHtfObs(true);
        save();
      });
    }
    $('#htfObShow').value = state.settings.htfObShow;
    $('#htfObShow').addEventListener('change', () => { state.settings.htfObShow = Number($('#htfObShow').value); updateHtfObs(true); save(); });
    for (const cb of document.querySelectorAll('[data-biastf]')) {
      cb.checked = (state.settings.biasTfs || BIAS_TFS).includes(cb.dataset.biastf);
      cb.addEventListener('change', () => {
        state.settings.biasTfs = [...document.querySelectorAll('[data-biastf]')].filter((x) => x.checked).map((x) => x.dataset.biastf);
        updateBias(true);
        save();
      });
    }
    // Indicators menu: opens under its button, closes on outside click or Esc.
    const indPanel = $('#indPanel');
    const placePanel = () => {
      const r = $('#btnInd').getBoundingClientRect();
      indPanel.style.left = `${Math.max(8, Math.min(r.left, innerWidth - indPanel.offsetWidth - 8))}px`;
      indPanel.style.top = `${r.bottom + 4}px`;
    };
    $('#btnInd').addEventListener('click', (e) => {
      e.stopPropagation();
      indPanel.classList.toggle('hidden');
      if (!indPanel.classList.contains('hidden')) placePanel();
    });
    document.addEventListener('mousedown', (e) => {
      if (!indPanel.classList.contains('hidden') && !indPanel.contains(e.target) && !$('#btnInd').contains(e.target)) indPanel.classList.add('hidden');
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') indPanel.classList.add('hidden'); });
    indPanel.addEventListener('click', () => setTimeout(updateIndCount, 0));
    addEventListener('resize', () => { if (!indPanel.classList.contains('hidden')) placePanel(); });

    $('#htfTf').addEventListener('change', () => { state.settings.htfTf = $('#htfTf').value; if (cursor >= 0) updateContext(true); save(); });

    const bosUi = () => {
      $('#btnBos').classList.toggle('on', state.settings.bos);
      $('#bosSet').classList.toggle('hidden', !state.settings.bos);
    };
    bosUi();
    $('#btnBos').addEventListener('click', () => { state.settings.bos = !state.settings.bos; bosUi(); updateStructure(true); save(); });
    for (const [id, key] of [['#bosLen', 'bosLen'], ['#bosShow', 'bosShow']]) {
      $(id).value = state.settings[key];
      $(id).addEventListener('change', () => { state.settings[key] = Number($(id).value); updateStructure(true); save(); });
    }

    const fvgUi = () => {
      $('#btnFvg').classList.toggle('on', state.settings.fvg);
      $('#fvgSet').classList.toggle('hidden', !state.settings.fvg);
    };
    fvgUi();
    $('#btnFvg').addEventListener('click', () => { state.settings.fvg = !state.settings.fvg; fvgUi(); updateFvgs(true); save(); });
    for (const [id, key] of [['#fvgMin', 'fvgMin'], ['#fvgShow', 'fvgShow']]) {
      $(id).value = state.settings[key];
      $(id).addEventListener('change', () => { state.settings[key] = Number($(id).value); updateFvgs(true); save(); });
    }

    $('#btnVol').addEventListener('click', () => { state.settings.vol = !state.settings.vol; applyIndicators(); save(); });
    $('#btnEma').addEventListener('click', () => { state.settings.ema = !state.settings.ema; applyIndicators(); save(); });
    $('#btnPanel').addEventListener('click', () => {
      state.settings.panel = !state.settings.panel;
      $('#panel').classList.toggle('hidden', !state.settings.panel);
      save();
    });

    $('#tools').addEventListener('click', (e) => {
      const b = e.target.closest('[data-tool]');
      if (b) setTool(b.dataset.tool);
    });
    $('#btnMagnet').addEventListener('click', () => {
      state.settings.magnet = !state.settings.magnet;
      $('#btnMagnet').classList.toggle('on', state.settings.magnet);
      chart.overrideOverlay({ groupId: 'drawing', mode: overlayMode() });
      save();
    });
    $('#btnHide').addEventListener('click', toggleHide);
    $('#btnClearDrawings').addEventListener('click', () => {
      if (!Object.keys(state.drawings).length) return;
      if (!confirm('Remove all drawings?')) return;
      suppressRemoved = true;
      chart.removeOverlay({ groupId: 'drawing' });
      suppressRemoved = false;
      state.drawings = {};
      save();
    });

    document.addEventListener('keydown', (e) => {
      const typing = ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName);
      if (typing) return;
      if (e.code === 'Space') { e.preventDefault(); $('#btnPlay').click(); }
      else if (e.key === 'ArrowRight' && e.shiftKey) { e.preventDefault(); $('#btnStep').click(); }
      else if (e.key === 'ArrowLeft' && e.shiftKey) { e.preventDefault(); $('#btnBack').click(); }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId) { chart.removeOverlay(selectedId); selectedId = null; }
      else if (e.key === 'Escape') setTool('cursor');
      else if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && TOOL_KEYS[e.key.toLowerCase()]) {
        e.preventDefault();
        setTool(TOOL_KEYS[e.key.toLowerCase()]);
      }
    });
  }

  // ---------- Boot ----------
  async function boot() {
    await loadState();
    await loadIndex();
    chart.setTimezone(state.settings.tz);
    buildTfButtons();
    markTf();
    bindInputs();
    updateIndCount();
    applyIndicators();
    $('#panel').classList.toggle('hidden', !state.settings.panel);
    $('#btnMagnet').classList.toggle('on', state.settings.magnet);
    $('#btnHide').classList.toggle('on', state.settings.hide);
    renderTags();
    renderLog();

    if (!available.length) {
      $('#loading').textContent = 'No data yet. In the project folder run: npm run fetch';
      return;
    }
    await goLatest();
    const ct = state.settings.cursorTime;
    $('#startAt').value = state.settings.startInput
      || utcToInput(ct || m1[m1.length - 1][0] - 3 * 86400000, state.settings.tz).slice(0, 11) + '00:00';
    // Keep every open window in step with the database.
    setInterval(() => syncFromServer(false), 4000);
    window.addEventListener('focus', () => syncFromServer(false));
    document.addEventListener('visibilitychange', () => { if (!document.hidden) syncFromServer(false); });
    // Opened from the review page: replay to an hour after that trade closed.
    const reviewId = new URLSearchParams(location.search).get('review');
    if (reviewId) {
      history.replaceState(null, '', '/');
      const t = state.trades.find((x) => String(x.id) === reviewId);
      if (t && t.exitTime) {
        await startAt(t.exitTime + 60 * MIN);
        toast(`Reviewing your ${t.side === 'buy' ? 'long' : 'short'} from ${fmtTime(t.entryTime)} (${t.r > 0 ? '+' : ''}${t.r}R)`, 5000);
      }
    }
    // Economic news calendar: load now and every 30 minutes (the server updates it in the background).
    const loadNews = () => GN.load().then(() => updateNews(true));
    loadNews();
    setInterval(loadNews, 30 * 60 * 1000);
    // Fetch the newest candles in the background, and again every 15 minutes.
    refreshLatest(false);
    setInterval(() => refreshLatest(false), 15 * 60 * 1000);
    $('#loading').classList.add('hidden');
  }
  boot();
})();
