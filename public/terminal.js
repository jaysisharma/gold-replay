/* Practice terminal: an MT5-style order window on the same replay data, database and
   accounts as the chart page. Each account has its own replay position, balance and
   prop-firm style rules (daily loss, max loss, profit target, minimum trading days). */
(() => {
  'use strict';
  const kc = window.klinecharts;
  const A = window.GRAccounts;
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];

  const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;
  const TF = { '1m': 1, '5m': 5, '15m': 15, '30m': 30, '1h': 60, '4h': 240, '1D': 1440 };
  const CONTRACT = A.CONTRACT;      // 100 oz per lot: $1 move = $100 per lot
  const STOP_OUT = 50;              // margin level % at which positions are closed
  const ORDER_NAMES = { market: '', buy_limit: 'Buy Limit', sell_limit: 'Sell Limit', buy_stop: 'Buy Stop', sell_stop: 'Sell Stop' };

  // ---------- State ----------
  let trades = [];                  // every trade in the database (chart page + terminal)
  let settings = {};                // shared settings (read only here: spread, timezone)
  let accounts = null;              // { active, list }
  let acct = null;                  // the active account (an object inside accounts.list)
  let serverRev = 0;
  let synced = new Map();           // trade id -> JSON last known on the server
  let journal = [];

  let m1 = [];                      // [[t,o,h,l,c,v], ...]
  let cursor = -1;                  // last revealed 1-minute bar
  let bars = [];
  let tf = localStorage.getItem('termTf') || '15m';
  let timer = null;
  let idSeq = 0;

  const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtP = (v) => (v == null || isNaN(v) ? '—' : Number(v).toFixed(2));
  const usd = (v, sign = false) => (sign && v > 0 ? '+' : v < 0 ? '−' : '') + '$' + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const cls = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : '');
  const round2 = (v) => Math.round(v * 100) / 100;
  const tz = () => settings.tz || 'Asia/Kathmandu';
  // Live: the real Dukascopy spread from the latest tick. Replay: the spread from settings.
  const spread = () => (live && live.spread != null ? live.spread : (settings.spread != null ? Number(settings.spread) : 0.3) || 0);
  const newId = () => Date.now() * 10 + (idSeq++ % 10);

  // ---------- Time ----------
  function tzOffset(ms, zone) {
    const f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - ms;
  }
  const nyCache = new Map();
  function nyOffset(t) {
    const k = Math.floor(t / HOUR);
    if (!nyCache.has(k)) nyCache.set(k, tzOffset(k * HOUR, 'America/New_York'));
    return nyCache.get(k);
  }
  // Same candles as the chart page: 4h and 1D follow the 17:00 New York trading day.
  function candleStart(t, size) {
    if (size < 240 * MIN) return Math.floor(t / size) * size;
    const off = nyOffset(t);
    return Math.floor((t + off - 17 * HOUR) / size) * size + 17 * HOUR - off;
  }
  const dayKey = (t) => candleStart(t, DAY); // trading day (17:00 New York to 17:00)
  function zonedToUtc(str, zone) {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(str || '');
    if (!m) return NaN;
    const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
    let t = guess - tzOffset(guess, zone);
    t = guess - tzOffset(t, zone);
    return t;
  }
  const utcToInput = (ms, zone) => new Date(ms + tzOffset(ms, zone)).toISOString().slice(0, 16);
  function fmtTime(ms, withDay = true) {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: tz(), ...(withDay ? { weekday: 'short' } : {}), day: '2-digit', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).format(new Date(ms));
  }
  const SESSIONS = [['Asia', 20, 24], ['London', 2, 5], ['NY', 7, 10]];
  function sessionOf(t) {
    const local = t + nyOffset(t);
    const hour = Math.floor((((local % DAY) + DAY) % DAY) / HOUR);
    for (const [name, h0, h1] of SESSIONS) if (hour >= h0 && hour < h1) return `${name} session`;
    return 'Off-session';
  }

  // ---------- Toast / journal ----------
  let toastTimer = null;
  function toast(msg, ms = 2800) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('on'), ms);
  }
  function log(msg) {
    journal.push({ t: cursor >= 0 ? m1[cursor][0] + MIN : Date.now(), msg });
    if (journal.length > 500) journal.shift();
    if (!$('#tab-journal').classList.contains('hidden')) renderJournal();
  }

  // ---------- Server ----------
  const snapshot = (list) => new Map(list.map((t) => [String(t.id), JSON.stringify(t)]));
  let saveTimer = null, saving = false, saveAgain = false;
  function save() { clearTimeout(saveTimer); saveTimer = setTimeout(flush, 300); }
  async function flush() {
    saveTimer = null;
    if (saving) { saveAgain = true; return; }
    saving = true;
    const now = snapshot(trades);
    const body = { trades: [], deleted: { drawings: [], trades: [] } };
    for (const t of trades) if (synced.get(String(t.id)) !== now.get(String(t.id))) body.trades.push(t);
    for (const id of synced.keys()) if (!now.has(id)) body.deleted.trades.push(Number(id));
    try {
      if (body.trades.length || body.deleted.trades.length) {
        const r = await fetch('/api/state', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        if (!r.ok) throw new Error(String(r.status));
        gotRev((await r.json()).rev);
        synced = now;
      }
    } catch {
      toast('Could not save: is the server running?');
    } finally {
      saving = false;
      if (saveAgain) { saveAgain = false; flush(); }
    }
  }
  let acctTimer = null;
  function saveAccounts(now) {
    clearTimeout(acctTimer);
    const go = async () => {
      acctTimer = null;
      try { gotRev(await A.save(accounts)); } catch { toast('Could not save the account: is the server running?'); }
    };
    if (now) go(); else acctTimer = setTimeout(go, 600);
  }
  function gotRev(rev) {
    const missed = rev !== serverRev + 1; // another window saved in between
    serverRev = rev;
    if (missed) syncFromServer(true);
  }
  // Remember the replay position of the active account (saved to the server on pause).
  function rememberCursor(persist) {
    if (!acct || cursor < 0) return;
    acct.cursorTime = m1[cursor][0];
    if (live && live.lastT) acct.liveT = live.lastT; // exact time live prices were applied up to
    if (persist) saveAccounts();
  }

  async function loadState() {
    const s = await (await fetch('/api/state', { cache: 'no-store' })).json();
    serverRev = s.rev;
    trades = s.trades || [];
    synced = snapshot(trades);
    settings = s.settings || {};
    const { accounts: acc, created } = A.ensure(s.accounts, settings.balStart);
    accounts = acc;
    acct = A.active(accounts);
    if (created) saveAccounts(true);
  }

  let syncing = false;
  async function syncFromServer(force) {
    if (syncing || saving || saveTimer || acctTimer) return;
    syncing = true;
    try {
      if (!force) {
        const { rev } = await (await fetch('/api/rev', { cache: 'no-store' })).json();
        if (rev <= serverRev) return;
      }
      const s = await (await fetch('/api/state', { cache: 'no-store' })).json();
      if (saving || saveTimer || acctTimer) return;
      serverRev = s.rev;
      trades = s.trades || [];
      synced = snapshot(trades);
      settings = s.settings || {};
      const keepCursor = acct && acct.cursorTime;
      const keepId = acct && acct.id;
      accounts = A.ensure(s.accounts, settings.balStart).accounts;
      // Keep this window on its own account and replay position.
      if (keepId && accounts.list.some((a) => a.id === keepId)) accounts.active = keepId;
      acct = A.active(accounts);
      if (acct.id === keepId && keepCursor) acct.cursorTime = keepCursor;
      fillAccountSelect();
      refresh(true);
    } catch {
      // server off: try again next tick
    } finally {
      syncing = false;
    }
  }

  // ---------- Data ----------
  async function loadData() {
    const idx = await (await fetch('/data/index.json', { cache: 'no-store' })).json();
    const months = idx.months || [];
    const parts = await Promise.all(months.map((m) => fetch(`/data/m1/${m}.json`).then((r) => r.json())));
    m1 = [].concat(...parts).sort((a, b) => a[0] - b[0]);
  }
  function indexBefore(ms) { // last index with time < ms
    let lo = 0, hi = m1.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (m1[mid][0] < ms) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }
  const cur = () => (cursor >= 0 ? m1[cursor] : null);
  const nowT = () => (live && live.lastT ? live.lastT : cursor >= 0 ? m1[cursor][0] + MIN : 0);
  const bid = () => (cur() ? cur()[4] : NaN);
  const ask = () => bid() + spread();

  // ---------- Account maths ----------
  const isTerm = (t) => t.src === 'terminal';
  const mine = () => (acct ? trades.filter((t) => A.acctOf(t) === acct.id) : []);
  const positions = () => mine().filter((t) => isTerm(t) && t.status === 'open');
  const pendings = () => mine().filter((t) => isTerm(t) && t.status === 'pending');
  const closedOf = () => mine().filter(A.isClosed);
  const balance = () => (acct ? A.balanceOf(acct, trades) : 0);
  const closePrice = (t) => (t.side === 'buy' ? bid() : ask()); // a buy closes at bid, a sell at ask
  const floating = (t) => (t.side === 'buy' ? bid() - t.entry : t.entry - ask()) * t.lots * CONTRACT;
  const equity = () => balance() + positions().reduce((s, t) => s + floating(t), 0);
  const marginUsed = () => positions().reduce((s, t) => s + A.marginFor(t.lots, t.entry, acct.lev), 0);
  function tradingDays() {
    const days = new Set();
    for (const t of mine()) if (t.entry != null && (t.status === 'open' || A.isClosed(t)) && !t.parent) days.add(dayKey(t.entryTime));
    return days.size;
  }
  const canTrade = () => acct && acct.status !== 'failed';

  // ---------- Orders ----------
  function validStops(side, ref, sl, tp) {
    if (sl != null && (side === 'buy' ? sl >= ref : sl <= ref)) return `Stop loss must be ${side === 'buy' ? 'below' : 'above'} ${fmtP(ref)}.`;
    if (tp != null && (side === 'buy' ? tp <= ref : tp >= ref)) return `Take profit must be ${side === 'buy' ? 'above' : 'below'} ${fmtP(ref)}.`;
    return null;
  }
  function baseTrade(side, lots, sl, tp) {
    const t = nowT();
    return {
      id: newId(), src: 'terminal', acct: acct.id, side, lots: round2(lots),
      entry: null, entryTime: t, placedTime: t, sl: sl ?? null, tp: tp ?? null, slPts: null,
      exit: null, exitTime: null, reason: null, pts: null, r: null, pnlUsd: null,
      tf, session: sessionOf(t), tags: [], note: '', mfe: 0, mae: 0,
    };
  }
  function checkCommon(lots) {
    if (!cur()) return 'No price yet.';
    if (!canTrade()) return 'This account has failed its rules. Open a new account or reset it.';
    if (!(lots >= 0.01)) return 'Volume must be at least 0.01 lots.';
    if (lots > 100) return 'Volume is too large (max 100 lots).';
    return null;
  }
  function marketOrder(side, lots, sl = null, tp = null) {
    lots = round2(Number(lots));
    const err = checkCommon(lots);
    if (err) return toast(err), false;
    const price = side === 'buy' ? ask() : bid();
    const ref = side === 'buy' ? bid() : ask();
    const se = validStops(side, ref, sl, tp);
    if (se) return toast(se), false;
    const need = A.marginFor(lots, price, acct.lev);
    const free = equity() - marginUsed();
    if (need > free) return toast(`Not enough money: needs ${usd(need)} margin, free margin is ${usd(free)}.`, 4000), false;
    const t = baseTrade(side, lots, sl, tp);
    Object.assign(t, { status: 'open', orderType: 'market', entry: price, slPts: sl != null ? round2(Math.abs(price - sl)) : null });
    trades.push(t);
    log(`#${String(t.id).slice(-7)} ${side} ${lots.toFixed(2)} XAUUSD at ${fmtP(price)}${sl != null ? ` sl ${fmtP(sl)}` : ''}${tp != null ? ` tp ${fmtP(tp)}` : ''}`);
    save();
    refresh(true);
    return true;
  }
  function pendingOrder(type, lots, price, sl = null, tp = null) {
    lots = round2(Number(lots));
    const err = checkCommon(lots);
    if (err) return toast(err), false;
    if (!(price > 0)) return toast('Enter the order price.'), false;
    const side = type.startsWith('buy') ? 'buy' : 'sell';
    const a = ask(), b = bid();
    const bad = { buy_limit: price >= a && 'below the ask', buy_stop: price <= a && 'above the ask', sell_limit: price <= b && 'above the bid', sell_stop: price >= b && 'below the bid' }[type];
    if (bad) return toast(`${ORDER_NAMES[type]} price must be ${bad} (${fmtP(side === 'buy' ? a : b)}).`, 4000), false;
    const se = validStops(side, price, sl, tp);
    if (se) return toast(se), false;
    const t = baseTrade(side, lots, sl, tp);
    Object.assign(t, { status: 'pending', orderType: type, orderPrice: round2(price) });
    trades.push(t);
    log(`#${String(t.id).slice(-7)} ${ORDER_NAMES[type].toLowerCase()} ${lots.toFixed(2)} XAUUSD at ${fmtP(price)} placed`);
    save();
    refresh(true);
    return true;
  }
  function closeTrade(t, price, time, reason) {
    t.status = 'closed';
    t.exit = round2(price);
    t.exitTime = time;
    t.reason = reason;
    t.pts = round2(t.side === 'buy' ? t.exit - t.entry : t.entry - t.exit);
    t.commission = round2((Number(acct.commission) || 0) * t.lots);
    t.pnlUsd = round2(t.pts * t.lots * CONTRACT - t.commission);
    t.r = t.slPts ? round2(t.pts / t.slPts) : null;
    t.durationMin = Math.round((time - t.entryTime) / MIN);
    log(`#${String(t.id).slice(-7)} ${reason.toLowerCase()}: ${t.side} ${t.lots.toFixed(2)} closed at ${fmtP(t.exit)}, ${usd(t.pnlUsd, true)}`);
  }
  // Close part (or all) of a position at the current price.
  function closeVolume(t, lots, reason = 'Manual close') {
    if (!cur()) return;
    lots = round2(Math.min(Number(lots) || t.lots, t.lots));
    if (lots < 0.01) return toast('Volume must be at least 0.01 lots.');
    if (lots >= t.lots - 1e-9) {
      closeTrade(t, closePrice(t), nowT(), reason);
    } else {
      const part = { ...t, id: newId(), parent: t.id, lots, tags: [...(t.tags || [])] };
      trades.push(part);
      closeTrade(part, closePrice(t), nowT(), 'Partial close');
      t.lots = round2(t.lots - lots);
    }
    save();
    afterClose();
    refresh(true);
  }
  function cancelOrder(t, reason = 'Cancelled') {
    t.status = 'cancelled';
    t.cancelTime = nowT();
    t.reason = reason;
    log(`#${String(t.id).slice(-7)} ${ORDER_NAMES[t.orderType].toLowerCase()} ${t.lots.toFixed(2)} at ${fmtP(t.orderPrice)} ${reason.toLowerCase()}`);
  }
  function fill(t, price, time) {
    t.status = 'open';
    t.entry = round2(price);
    t.entryTime = time;
    t.filledTime = time;
    t.session = sessionOf(time);
    t.slPts = t.sl != null ? round2(Math.abs(t.entry - t.sl)) : null;
    log(`#${String(t.id).slice(-7)} ${ORDER_NAMES[t.orderType].toLowerCase()} filled: ${t.side} ${t.lots.toFixed(2)} at ${fmtP(t.entry)}`);
  }

  // ---------- Engine: one 1-minute bar ----------
  function newDay(ts) {
    const k = dayKey(ts);
    if (acct.day && acct.day.key === k) return;
    // Daily loss is measured from the higher of balance and equity at the day's open.
    // Live, that is known exactly. After going back in time (or on a fresh page) the
    // equity at the open isn't stored, so the balance at the open is used.
    if (!acct.day && cursor >= 0 && k < m1[cursor][0]) acct.day = { key: k, ref: round2(balanceAt(k)) };
    else acct.day = { key: k, ref: round2(Math.max(balance(), equity())) };
  }
  const balanceAt = (t) => acct.start + mine().reduce((sum, x) => sum + (A.isClosed(x) && x.pnlUsd != null && x.exitTime <= t ? x.pnlUsd : 0), 0);
  function processBar(r, endT) {
    const [ts, o, h, l] = r;
    const end = endT ?? ts + MIN; // live: the time of the newest tick
    const s = spread();
    let changed = false;
    newDay(ts);

    for (const t of pendings()) {
      const p = t.orderPrice;
      let px = null;
      if (t.orderType === 'buy_limit' && l + s <= p) px = Math.min(o + s, p);
      else if (t.orderType === 'buy_stop' && h + s >= p) px = Math.max(o + s, p);
      else if (t.orderType === 'sell_limit' && h >= p) px = Math.max(o, p);
      else if (t.orderType === 'sell_stop' && l <= p) px = Math.min(o, p);
      if (px == null) continue;
      changed = true;
      if (A.marginFor(t.lots, px, acct.lev) > equity() - marginUsed()) cancelOrder(t, 'Cancelled: not enough money');
      else fill(t, px, end);
    }

    // Stop loss / take profit. If both sit inside the same minute, the stop counts first.
    for (const t of positions()) {
      const fav = t.side === 'buy' ? h - t.entry : t.entry - (l + s);
      const adv = t.side === 'buy' ? t.entry - l : (h + s) - t.entry;
      t.mfe = round2(Math.max(t.mfe || 0, fav));
      t.mae = round2(Math.max(t.mae || 0, adv));
      if (t.side === 'buy') {
        if (t.sl != null && l <= t.sl) { closeTrade(t, o < t.sl ? o : t.sl, end, 'Stop loss'); changed = true; }
        else if (t.tp != null && h >= t.tp) { closeTrade(t, o > t.tp ? o : t.tp, end, 'Take profit'); changed = true; }
      } else {
        if (t.sl != null && h + s >= t.sl) { closeTrade(t, o + s > t.sl ? o + s : t.sl, end, 'Stop loss'); changed = true; }
        else if (t.tp != null && l + s <= t.tp) { closeTrade(t, o + s < t.tp ? o + s : t.tp, end, 'Take profit'); changed = true; }
      }
    }

    // Worst equity inside this minute (lows for buys, highs for sells).
    const open = positions();
    if (open.length) {
      const worst = (t) => (t.side === 'buy' ? l : h + s);
      const eqWorst = balance() + open.reduce((sum, t) => sum + (t.side === 'buy' ? worst(t) - t.entry : t.entry - worst(t)) * t.lots * CONTRACT, 0);
      const closeAllWorst = (reason) => { for (const t of positions()) closeTrade(t, worst(t), end, reason); changed = true; };
      const rule = breachedRule(eqWorst);
      if (rule) {
        closeAllWorst(rule);
        for (const t of pendings()) cancelOrder(t, 'Cancelled: account failed');
        failAccount(`${rule} broken on ${fmtTime(end)}`, end);
      } else {
        const m = marginUsed();
        if (m > 0 && (eqWorst / m) * 100 <= STOP_OUT) {
          closeAllWorst(`Stop out`);
          toast(`Stop out: margin level fell to ${STOP_OUT}%. All positions closed.`, 5000);
        }
      }
    }
    if (changed) { save(); afterClose(); }
    return changed;
  }
  function breachedRule(eq) {
    if (!acct || acct.status !== 'active') return null;
    if (acct.daily > 0 && acct.day && eq <= acct.day.ref - (acct.start * acct.daily) / 100) return 'Daily loss limit';
    if (acct.max > 0 && eq <= acct.start * (1 - acct.max / 100)) return 'Max loss limit';
    return null;
  }
  function failAccount(note, time) {
    acct.status = 'failed';
    acct.statusNote = note;
    acct.statusTime = time;
    pause();
    log(`Account failed: ${note}`);
    toast(`Account failed: ${note}`, 6000);
    saveAccounts(true);
  }
  // A closed trade can complete the profit target.
  function afterClose() {
    if (!acct || acct.status !== 'active' || !(acct.target > 0) || positions().length) return;
    const goal = acct.start * (1 + acct.target / 100);
    if (balance() >= goal && tradingDays() >= (acct.minDays || 0)) {
      acct.status = 'passed';
      acct.statusNote = `Profit target reached on ${fmtTime(nowT())} with ${tradingDays()} trading days`;
      acct.statusTime = nowT();
      pause();
      log(`Account passed: ${acct.statusNote}`);
      toast('Profit target reached: phase passed!', 6000);
      saveAccounts(true);
    }
  }

  // Undo everything after time T (going back in the replay).
  function rollback(T) {
    if (acct.liveT > T) delete acct.liveT;
    const list = mine().filter(isTerm);
    const del = new Set();
    for (const t of list) {
      if (t.placedTime > T) { del.add(t.id); continue; }
      if (t.parent && t.exitTime > T) {
        const parent = trades.find((x) => x.id === t.parent);
        if (parent) parent.lots = round2(parent.lots + t.lots);
        del.add(t.id);
      }
    }
    for (const t of list) {
      if (del.has(t.id) || t.parent) continue;
      if (t.status === 'cancelled' && t.cancelTime > T) {
        Object.assign(t, { status: 'pending', cancelTime: null, reason: null });
      }
      if (t.status === 'closed' && t.exitTime > T) {
        Object.assign(t, { status: 'open', exit: null, exitTime: null, reason: null, pts: null, r: null, pnlUsd: null, commission: null, durationMin: null });
      }
      if (t.status === 'open' && t.filledTime && t.filledTime > T) {
        Object.assign(t, { status: 'pending', entry: null, entryTime: t.placedTime, filledTime: null, slPts: null, mfe: 0, mae: 0 });
      }
    }
    if (del.size) trades = trades.filter((t) => !del.has(t.id));
    if (acct.status !== 'active' && acct.statusTime > T) {
      acct.status = 'active';
      acct.statusNote = '';
      acct.statusTime = null;
    }
    acct.day = null;
    save();
    saveAccounts();
  }

  // ---------- Chart ----------
  const chart = kc.init('chart', { styles: 'dark' });
  chart.setStyles({
    grid: { horizontal: { color: '#1f2430' }, vertical: { color: '#1f2430' } },
    candle: {
      bar: {
        upColor: '#089981', downColor: '#f23645', noChangeColor: '#787b86',
        upBorderColor: '#089981', downBorderColor: '#f23645', noChangeBorderColor: '#787b86',
        upWickColor: '#089981', downWickColor: '#f23645', noChangeWickColor: '#787b86',
      },
      priceMark: { last: { upColor: '#089981', downColor: '#f23645', noChangeColor: '#787b86' } },
      tooltip: { showRule: 'follow_cross' },
    },
    xAxis: { axisLine: { color: '#2a2e39' }, tickText: { color: '#b2b5be' } },
    yAxis: { axisLine: { color: '#2a2e39' }, tickText: { color: '#b2b5be' } },
    separator: { color: '#2a2e39' },
  });
  chart.setOffsetRightDistance(60);
  // Keep the chart sized to its box (the status bar and window size change it).
  new ResizeObserver(() => chart.resize()).observe(document.getElementById('chart'));

  // A full-width price line with a label: positions, stops, targets and pending orders.
  kc.registerOverlay({
    name: 'termLine',
    totalStep: 2,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ overlay, coordinates, bounding }) => {
      if (!coordinates.length) return [];
      const d = overlay.extendData || {};
      const y = coordinates[0].y;
      return [
        { type: 'line', ignoreEvent: true, attrs: { coordinates: [{ x: 0, y }, { x: bounding.width, y }] }, styles: { color: d.color, size: 1, style: d.dash ? 'dashed' : 'solid', dashedValue: [5, 4] } },
        {
          type: 'text', ignoreEvent: true,
          attrs: { x: bounding.width - 6, y: y - 2, text: d.text, align: 'right', baseline: 'bottom' },
          styles: { color: '#fff', size: 11, backgroundColor: d.color, borderRadius: 2, paddingLeft: 4, paddingRight: 4, paddingTop: 1, paddingBottom: 1 },
        },
      ];
    },
  });
  function drawLines() {
    chart.removeOverlay({ groupId: 'term' });
    if (!bars.length || !acct) return;
    const ts = bars[bars.length - 1][0];
    const line = (value, color, text, dash) => chart.createOverlay({
      name: 'termLine', groupId: 'term', lock: true, points: [{ timestamp: ts, value }], extendData: { color, text, dash },
    });
    // While a line is being dragged, show it at the dragged price.
    const lv = (t, key) => (drag && drag.moved && drag.t === t && drag.key === key ? drag.value : t[key]);
    for (const t of positions()) {
      const pl = floating(t);
      line(t.entry, t.side === 'buy' ? '#2962ff' : '#e0485a', `#${String(t.id).slice(-5)} ${t.side.toUpperCase()} ${t.lots.toFixed(2)}  ${usd(pl, true)}`);
      const at = (p) => usd((t.side === 'buy' ? p - t.entry : t.entry - p) * t.lots * CONTRACT, true);
      const sl = lv(t, 'sl'), tp = lv(t, 'tp');
      if (sl != null) line(sl, '#f23645', `SL ${fmtP(sl)}  ${at(sl)}`, true);
      if (tp != null) line(tp, '#089981', `TP ${fmtP(tp)}  ${at(tp)}`, true);
    }
    for (const t of pendings()) {
      const op = lv(t, 'orderPrice'), sl = lv(t, 'sl'), tp = lv(t, 'tp');
      line(op, '#f5a623', `#${String(t.id).slice(-5)} ${ORDER_NAMES[t.orderType].toUpperCase()} ${t.lots.toFixed(2)}  ${fmtP(op)}`, true);
      if (sl != null) line(sl, 'rgba(242,54,69,.6)', `SL ${fmtP(sl)}`, true);
      if (tp != null) line(tp, 'rgba(8,153,129,.6)', `TP ${fmtP(tp)}`, true);
    }
  }

  // ---------- Drag lines on the chart ----------
  // Drag an SL, TP or pending-order line to move it. Drag a position's own line to add a stop or target:
  // towards a loss sets the stop loss, towards a profit sets the take profit.
  let drag = null; // { t, key, value, y0, moved }
  const chartEl = document.getElementById('chart');
  const PANE = { paneId: 'candle_pane', absolute: true };
  const yOf = (price) => { const c = chart.convertToPixel([{ timestamp: bars[bars.length - 1][0], value: price }], PANE); return c && c[0] ? c[0].y : NaN; };
  const priceAt = (y) => { const c = chart.convertFromPixel([{ x: 10, y }], PANE); return c && c[0] ? c[0].value : NaN; };
  const localY = (e) => e.clientY - chartEl.getBoundingClientRect().top;
  function lineAt(y) {
    if (!bars.length || !acct) return null;
    const cands = [];
    for (const t of positions()) {
      if (t.sl != null) cands.push({ t, key: 'sl', p: t.sl });
      if (t.tp != null) cands.push({ t, key: 'tp', p: t.tp });
      cands.push({ t, key: 'new', p: t.entry });
    }
    for (const t of pendings()) {
      if (t.sl != null) cands.push({ t, key: 'sl', p: t.sl });
      if (t.tp != null) cands.push({ t, key: 'tp', p: t.tp });
      cands.push({ t, key: 'orderPrice', p: t.orderPrice });
    }
    let best = null, bd = 5; // pixels
    for (const c of cands) {
      const d = Math.abs(yOf(c.p) - y);
      if (d <= bd) { best = c; bd = d; }
    }
    return best;
  }
  // Which line a drag from a position's own line becomes, given where the pointer is now.
  function newKey(t, price) {
    const ref = t.side === 'buy' ? bid() : ask();
    const losing = t.side === 'buy' ? price < ref : price > ref;
    return losing ? 'sl' : 'tp';
  }
  chartEl.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || !canTrade()) return;
    const hit = lineAt(localY(e));
    if (!hit) return;
    e.stopPropagation(); e.preventDefault(); // keep the chart from panning
    drag = { t: hit.t, key: hit.key, from: hit.key, value: hit.p, y0: localY(e), moved: false };
  }, true);
  window.addEventListener('mousemove', (e) => {
    if (drag) {
      const y = localY(e);
      if (!drag.moved && Math.abs(y - drag.y0) < 3) return;
      drag.moved = true;
      drag.value = round2(priceAt(y));
      if (drag.from === 'new') drag.key = newKey(drag.t, drag.value);
      drawLines();
      return;
    }
    if (e.target.closest && e.target.closest('#chart')) {
      const hit = canTrade() && lineAt(localY(e));
      chartEl.classList.toggle('lineHover', !!hit);
      chartEl.title = hit ? (hit.key === 'new' ? 'Drag to set a stop loss or take profit' : 'Drag to move') : '';
    }
  }, true);
  window.addEventListener('mouseup', () => {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (!d.moved || !(d.value > 0) || d.key === 'new') return drawLines();
    const t = d.t;
    const sl = d.key === 'sl' ? d.value : t.sl, tp = d.key === 'tp' ? d.value : t.tp;
    const err = modifyTrade(t, sl, tp, t.status === 'pending' ? (d.key === 'orderPrice' ? d.value : t.orderPrice) : null);
    if (err) { toast(err); drawLines(); }
  }, true);
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && drag) { drag = null; drawLines(); } }, true);

  const bucket = (t) => candleStart(t, TF[tf] * MIN);
  const toK = (b) => ({ timestamp: b[0], open: b[1], high: b[2], low: b[3], close: b[4], volume: b[5] });
  function addToBars(r) {
    const bt = bucket(r[0]);
    const last = bars[bars.length - 1];
    if (last && last[0] === bt) {
      last[2] = Math.max(last[2], r[2]); last[3] = Math.min(last[3], r[3]); last[4] = r[4]; last[5] += r[5];
      return last;
    }
    const b = [bt, r[1], r[2], r[3], r[4], r[5]];
    bars.push(b);
    return b;
  }
  function rebuild() {
    bars = [];
    // Enough history for context without aggregating every minute ever downloaded.
    const from = Math.max(0, indexBefore((cur() ? cur()[0] : 0) - 400 * TF[tf] * MIN) + 1);
    for (let i = from; i <= cursor; i++) addToBars(m1[i]);
    chart.setTimezone(tz());
    chart.applyNewData(bars.map(toK));
    chart.scrollToRealTime();
    refresh(true);
  }

  // ---------- Replay ----------
  function advance() {
    if (cursor >= m1.length - 1) {
      pause();
      toast('End of downloaded data. Press LIVE to follow real-time prices.');
      return false;
    }
    cursor++;
    const r = m1[cursor];
    chart.updateData(toK(addToBars(r)));
    processBar(r);
    return true;
  }
  function step() {
    if (!acct) return;
    if ($('#stepMode').value === 'minute') advance();
    else {
      if (!advance()) return;
      const bt = bucket(m1[cursor][0]);
      while (cursor < m1.length - 1 && bucket(m1[cursor + 1][0]) === bt) if (!advance()) break;
    }
    rememberCursor(false);
    refresh(false);
  }
  function stepBack() {
    stopLive();
    pause();
    if (cursor <= 0) return;
    if ($('#stepMode').value === 'minute') cursor--;
    else cursor = Math.max(0, indexBefore(bucket(m1[cursor][0])));
    rollback(nowT());
    rememberCursor(true);
    rebuild();
  }
  function play() {
    if (timer) return pause();
    if (live) stopLive();
    if (acct.status === 'failed') toast('This account has failed: you can replay prices but not trade.');
    $('#btnPlay').textContent = '⏸';
    const speed = Number($('#speed').value) || 1;
    timer = setInterval(step, 1000 / speed);
  }
  function pause() {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
    $('#btnPlay').textContent = '▶';
    rememberCursor(true);
  }
  function jumpTo(ms) {
    stopLive();
    pause();
    if (!(ms > 0)) return toast('Pick a date and time.');
    const now = nowT();
    if (ms > now) {
      // Forward: run every minute in between, so orders, stops and rules all trigger.
      const was = acct.status;
      while (cursor < m1.length - 1 && m1[cursor + 1][0] < ms) {
        cursor++;
        processBar(m1[cursor]);
        if (acct.status !== was) { toast(`Stopped at ${fmtTime(nowT())}: ${acct.statusNote}`, 6000); break; }
      }
    } else {
      cursor = Math.max(0, indexBefore(ms));
      rollback(nowT());
    }
    rememberCursor(true);
    rebuild();
  }
  function cursorFor(a) {
    if (a.cursorTime) return Math.max(0, indexBefore(a.cursorTime + 1));
    return Math.max(0, m1.length - 1 - 7 * 24 * 60);
  }

  // ---------- Live prices ----------
  // The server polls Dukascopy's tick feed (about a second behind the market) and saves
  // each finished minute to the history files. Here every batch of new ticks is applied
  // like a small candle: orders fill, stops and targets hit, and rules are checked
  // against only the prices since the last batch, so a trade opened now is never hit
  // by a price from earlier in the same minute.
  let live = null; // { since, lastT, spread, timer, saveAt }
  async function goLive() {
    pause();
    live = { since: 0, lastT: 0, spread: null, timer: null, saveAt: 0 };
    setLiveUi('Connecting to live prices…');
    livePoll();
  }
  function stopLive() {
    if (!live) return;
    clearTimeout(live.timer);
    live = null;
    setLiveUi();
    rememberCursor(true);
    if (acct) refresh(true);
  }
  function setLiveUi(msg) {
    $('#modeBadge').textContent = live ? 'LIVE' : 'REPLAY';
    $('#modeBadge').classList.toggle('live', !!live);
    $('#btnLive').classList.toggle('on', !!live);
    $('#btnLive').textContent = live ? '■ Stop live' : '● LIVE';
    if (msg != null) $('#rtime').textContent = msg;
  }
  async function livePoll() {
    const me = live;
    if (!me) return;
    let wait = 2000;
    try {
      const r = await (await fetch(`/api/live?since=${me.since}`, { cache: 'no-store' })).json();
      if (live !== me) return;
      if (r.state === 'starting' || r.state === 'off') {
        setLiveUi(r.message || 'Starting live prices…');
      } else if (!me.since) {
        await catchUp();
        if (live !== me) return;
      } else {
        if (r.ticks.length) applyTicks(r.ticks);
        if (r.state === 'closed') { wait = 15000; setLiveUi(`Live · ${r.message}`); }
        else if (r.state === 'error') { wait = 5000; setLiveUi(r.message); }
        else showLiveTime();
      }
    } catch {
      if (live !== me) return;
      setLiveUi('Live: cannot reach the server. Retrying…');
      wait = 5000;
    }
    if (live === me) me.timer = setTimeout(livePoll, wait);
  }
  // First answer from the server: reload the history files (now up to a minute or two
  // ago), then run this account forward through every minute up to the newest one.
  async function catchUp() {
    const keepT = cursor >= 0 ? m1[cursor][0] : 0;
    await loadData();
    cursor = Math.max(0, indexBefore(keepT + 1));
    if (!live) return rebuild();
    const last = m1.length - 1;
    const busy = positions().length + pendings().length;
    if (busy && cursor < last && m1[last][0] - m1[cursor][0] > DAY &&
      !confirm(`Going live runs this account forward from ${fmtTime(nowT())} to now. Your ${busy} open trade(s)/order(s) will be checked against every minute in between, so stops, targets and the loss limits can trigger (and could fail the account). Continue?`)) {
      return stopLive();
    }
    while (cursor < last) { cursor++; processBar(m1[cursor]); }
    // Ask for ticks after the newest saved minute, but never for prices from before this
    // account's latest activity (a trade placed or closed, or the last live tick it saw):
    // those must not touch trades that didn't exist yet.
    let floor = acct.liveT || 0;
    for (const t of mine()) for (const k of ['placedTime', 'filledTime', 'exitTime', 'cancelTime']) if (t[k] > floor) floor = t[k];
    live.since = Math.max(m1[last][0] + MIN - 1, Math.min(floor, Date.now()));
    rememberCursor(true);
    rebuild();
    showLiveTime();
  }
  function applyTicks(list) {
    // One piece per minute, built only from the new ticks.
    let i = 0, changed = false;
    while (i < list.length) {
      const m = list[i][0] - (list[i][0] % MIN);
      let j = i, o = list[i][1], h = o, l = o, c = o, v = 0;
      for (; j < list.length && list[j][0] - (list[j][0] % MIN) === m; j++) {
        const b = list[j][1];
        h = Math.max(h, b); l = Math.min(l, b); c = b; v += list[j][3] || 0;
      }
      const lastTick = list[j - 1];
      live.spread = Math.max(0, round2(lastTick[2] - lastTick[1]));
      live.lastT = lastTick[0];
      const piece = [m, o, h, l, c, v];
      const tail = m1[m1.length - 1];
      if (tail && tail[0] === m) { tail[2] = Math.max(tail[2], h); tail[3] = Math.min(tail[3], l); tail[4] = c; tail[5] += v; }
      else if (!tail || m > tail[0]) m1.push([m, o, h, l, c, v]);
      cursor = m1.length - 1;
      chart.updateData(toK(addToBars(piece)));
      if (processBar(piece, live.lastT)) changed = true;
      i = j;
    }
    live.since = live.lastT;
    rememberCursor(false);
    if (Date.now() - live.saveAt > 30000) { live.saveAt = Date.now(); saveAccounts(); }
    refresh(changed); // a fill or close redraws the tables and the account list too
  }
  function showLiveTime() {
    if (!live || !live.lastT) return setLiveUi('Live · waiting for the next tick…');
    const age = Math.max(0, Math.round((Date.now() - live.lastT) / 1000));
    setLiveUi(`Live · Dukascopy · last tick ${fmtTime(live.lastT)} (${age}s ago) · spread ${spread().toFixed(2)}`);
  }

  // ---------- Rendering ----------
  function refresh(full) {
    if (!acct) return;
    const r = cur();
    if (r) {
      $('#mwBid').textContent = fmtP(bid());
      $('#mwAsk').textContent = fmtP(ask());
      $('#mwSpr').textContent = Math.round(spread() * 100);
      $('#ocBid').textContent = fmtP(bid());
      $('#ocAsk').textContent = fmtP(ask());
      $('#ocSpr').textContent = `spread ${spread().toFixed(2)}`;
      $('#clock').textContent = fmtTime(nowT());
      if (!live) $('#rtime').textContent = `Replay time · ${fmtTime(nowT())} (${tz()})`;
      // Trading day stats (17:00 New York open).
      const ds = dayKey(r[0]);
      let hi = -Infinity, lo = Infinity;
      for (let i = cursor; i >= 0 && m1[i][0] >= ds; i--) { hi = Math.max(hi, m1[i][2]); lo = Math.min(lo, m1[i][3]); }
      const pi = indexBefore(ds);
      $('#mwHi').textContent = fmtP(hi);
      $('#mwLo').textContent = fmtP(lo);
      if (pi >= 0) {
        const ch = r[4] - m1[pi][4];
        $('#mwChg').textContent = `${ch >= 0 ? '+' : ''}${ch.toFixed(2)} (${((ch / m1[pi][4]) * 100).toFixed(2)}%)`;
        $('#mwChg').className = cls(ch);
      }
      $('#mwLev').textContent = `1:${acct.lev}`;
      $('#mwMargin').textContent = usd(A.marginFor(1, r[4], acct.lev));
    }
    drawLines();
    renderSummary();
    renderObjectives();
    renderStatus();
    if (full || !$('#tab-trade').classList.contains('hidden')) renderTrade();
    if (full) { renderHistory(); renderJournal(); fillAccountSelect(); }
    if (!$('#orderModal').classList.contains('hidden')) updatePreview();
  }

  function renderSummary() {
    const bal = balance(), eq = equity(), m = marginUsed();
    const lvl = m > 0 ? `${((eq / m) * 100).toFixed(2)}%` : '—';
    $('#summary').innerHTML = `
      <div><span>Balance:</span> <b>${usd(bal)}</b></div>
      <div><span>Equity:</span> <b class="${cls(eq - bal)}">${usd(eq)}</b></div>
      <div><span>Margin:</span> <b>${usd(m)}</b></div>
      <div><span>Free margin:</span> <b>${usd(eq - m)}</b></div>
      <div><span>Margin level:</span> <b>${lvl}</b></div>`;
  }

  const typeLabel = (t) => (t.status === 'pending' || t.orderType && t.orderType !== 'market' && t.status === 'cancelled' ? ORDER_NAMES[t.orderType] : t.side);
  function renderTrade() {
    const pos = positions().sort((a, b) => a.entryTime - b.entryTime);
    const pen = pendings().sort((a, b) => a.placedTime - b.placedTime);
    if (!pos.length && !pen.length) {
      $('#tab-trade').innerHTML = `<div class="empty">No open positions or orders. Use <b>BUY</b> / <b>SELL</b> on the chart for a market order, or <b>New Order</b> (F9) for stops, targets and pending orders.</div>`;
      return;
    }
    let total = 0;
    const rows = pos.map((t) => {
      const pl = floating(t);
      total += pl;
      return `<tr>
        <td>XAUUSD</td><td>${String(t.id).slice(-7)}</td><td>${fmtTime(t.entryTime, false)}</td>
        <td class="${t.side === 'buy' ? 'up' : 'down'}">${t.side}</td><td class="num">${t.lots.toFixed(2)}</td>
        <td class="num">${fmtP(t.entry)}</td><td class="num">${fmtP(t.sl)}</td><td class="num">${fmtP(t.tp)}</td>
        <td class="num">${fmtP(closePrice(t))}</td><td class="num ${cls(pl)}">${usd(pl, true)}</td>
        <td><div class="act"><button data-mod="${t.id}" title="Modify or partly close">✎</button><button data-close="${t.id}" title="Close at market">✕</button></div></td>
      </tr>`;
    }).join('');
    const prow = pen.map((t) => `<tr class="sub">
        <td>XAUUSD</td><td>${String(t.id).slice(-7)}</td><td>${fmtTime(t.placedTime, false)}</td>
        <td>${ORDER_NAMES[t.orderType].toLowerCase()}</td><td class="num">${t.lots.toFixed(2)}</td>
        <td class="num">${fmtP(t.orderPrice)}</td><td class="num">${fmtP(t.sl)}</td><td class="num">${fmtP(t.tp)}</td>
        <td class="num">${fmtP(t.side === 'buy' ? ask() : bid())}</td><td class="num">placed</td>
        <td><div class="act"><button data-mod="${t.id}" title="Modify">✎</button><button data-cancel="${t.id}" title="Delete order">✕</button></div></td>
      </tr>`).join('');
    $('#tab-trade').innerHTML = `<table class="tt">
      <thead><tr><th>Symbol</th><th>Ticket</th><th>Time</th><th>Type</th><th class="num">Volume</th><th class="num">Price</th><th class="num">S / L</th><th class="num">T / P</th><th class="num">Price</th><th class="num">Profit</th><th></th></tr></thead>
      <tbody>${rows}${prow}
      ${pos.length ? `<tr class="total"><td colspan="9">Floating profit</td><td class="num ${cls(total)}">${usd(total, true)}</td><td>${pos.length > 1 ? '<div class="act"><button data-closeall title="Close every position">Close all</button></div>' : ''}</td></tr>` : ''}
      </tbody></table>`;
  }

  function renderHistory() {
    const done = closedOf().sort((a, b) => b.exitTime - a.exitTime);
    if (!done.length) { $('#tab-history').innerHTML = '<div class="empty">No closed trades on this account yet.</div>'; return; }
    const sum = (f) => done.reduce((s, t) => s + (f(t) || 0), 0);
    const profit = sum((t) => t.pnlUsd), comm = sum((t) => t.commission);
    const wins = done.filter((t) => (t.pnlUsd || 0) > 0).length;
    const rows = done.slice(0, 300).map((t) => `<tr>
      <td>${fmtTime(t.entryTime, false)}</td><td>${String(t.id).slice(-7)}</td>
      <td class="${t.side === 'buy' ? 'up' : 'down'}">${t.side}${t.orderType && t.orderType !== 'market' ? ` <span class="muted">(${ORDER_NAMES[t.orderType].toLowerCase()})</span>` : ''}</td>
      <td class="num">${t.lots != null ? t.lots.toFixed(2) : '—'}</td><td class="num">${fmtP(t.entry)}</td>
      <td class="num">${fmtP(t.sl)}</td><td class="num">${fmtP(t.tp)}</td>
      <td>${fmtTime(t.exitTime, false)}</td><td class="num">${fmtP(t.exit)}</td>
      <td class="num">${t.commission ? usd(-t.commission) : '0.00'}</td>
      <td class="num ${cls(t.pnlUsd || 0)}">${t.pnlUsd != null ? usd(t.pnlUsd, true) : '—'}</td>
      <td class="muted">${esc(t.reason || '')}${isTerm(t) ? '' : ' · chart page'}</td>
    </tr>`).join('');
    $('#tab-history').innerHTML = `<table class="tt">
      <thead><tr><th>Open time</th><th>Ticket</th><th>Type</th><th class="num">Volume</th><th class="num">Price</th><th class="num">S / L</th><th class="num">T / P</th><th>Close time</th><th class="num">Price</th><th class="num">Commission</th><th class="num">Profit</th><th>Reason</th></tr></thead>
      <tbody>${rows}
      <tr class="total"><td colspan="9">Deposit ${usd(acct.start)} · ${done.length} trades · ${wins} wins (${Math.round((wins / done.length) * 100)}%)</td><td class="num">${comm ? usd(-comm) : '0.00'}</td><td class="num ${cls(profit)}">${usd(profit, true)}</td><td>Balance ${usd(balance())}</td></tr>
      </tbody></table>`;
  }

  function renderJournal() {
    if (!journal.length) { $('#tab-journal').innerHTML = '<div class="empty">Order activity in this window shows here.</div>'; return; }
    $('#tab-journal').innerHTML = `<div class="journal">${journal.slice().reverse().map((j) => `<div><span class="t">${fmtTime(j.t, false)}</span>${esc(j.msg)}</div>`).join('')}</div>`;
  }

  function renderStatus() {
    const el = $('#statusBar');
    if (!acct || acct.status === 'active') { el.className = 'status hidden'; return; }
    el.className = `status ${acct.status}`;
    el.innerHTML = acct.status === 'failed'
      ? `✕ Account failed: ${esc(acct.statusNote)}. Trading is locked. Open a new account or reset this one (⚙).`
      : `✓ Phase passed: ${esc(acct.statusNote)}. <button class="btn small" id="btnNextPhase">Open next phase</button>`;
    const b = $('#btnNextPhase');
    if (b) b.onclick = () => openAcctDialog(false, acct.type === '2step-p1' ? '2step-p2' : '2step-funded');
  }

  function renderObjectives() {
    if (!acct) return;
    if (cur() && (!acct.day || acct.day.key !== dayKey(cur()[0]))) newDay(cur()[0]);
    const bal = balance(), eq = equity();
    const rows = [];
    const bar = (pct, kind) => `<div class="bar"><i class="${kind || ''}" style="width:${Math.max(0, Math.min(100, pct)).toFixed(1)}%"></i></div>`;
    const stateTxt = { active: '<span>In progress</span>', failed: '<span class="down">Failed</span>', passed: '<span class="up">Passed</span>' }[acct.status];
    rows.push(`<div class="state">${esc(A.TYPES[acct.type]?.label || 'Account')} · ${stateTxt}</div>`);
    if (acct.target > 0) {
      const goal = (acct.start * acct.target) / 100;
      const made = bal - acct.start;
      rows.push(`<div class="row"><div class="lbl"><span>Profit target ${acct.target}%</span><b class="${cls(made)}">${usd(made, true)} / ${usd(goal)}</b></div>${bar((made / goal) * 100)}</div>`);
    }
    if (acct.daily > 0) {
      const lim = (acct.start * acct.daily) / 100;
      const ref = acct.day ? acct.day.ref : Math.max(bal, eq);
      const lost = Math.max(0, ref - eq);
      const p = (lost / lim) * 100;
      rows.push(`<div class="row"><div class="lbl"><span>Daily loss ${acct.daily}%</span><b>${usd(lost)} / ${usd(lim)}</b></div>${bar(p, p > 75 ? 'bad' : 'warn')}<div class="note">Equity must stay above ${usd(ref - lim)} today</div></div>`);
    }
    if (acct.max > 0) {
      const lim = (acct.start * acct.max) / 100;
      const lost = Math.max(0, acct.start - eq);
      const p = (lost / lim) * 100;
      rows.push(`<div class="row"><div class="lbl"><span>Max loss ${acct.max}%</span><b>${usd(lost)} / ${usd(lim)}</b></div>${bar(p, p > 75 ? 'bad' : 'warn')}<div class="note">Equity must stay above ${usd(acct.start - lim)}</div></div>`);
    }
    if (acct.minDays > 0) {
      const d = tradingDays();
      rows.push(`<div class="row"><div class="lbl"><span>Min trading days</span><b>${d} / ${acct.minDays}</b></div>${bar((d / acct.minDays) * 100)}</div>`);
    }
    if (!(acct.target > 0) && !(acct.daily > 0) && !(acct.max > 0)) rows.push('<div class="note">No rules on this account.</div>');
    rows.push(`<div class="note">Leverage 1:${acct.lev}${acct.commission ? ` · commission ${usd(acct.commission)}/lot` : ''} · stop out at ${STOP_OUT}% margin level</div>`);
    $('#objectives').innerHTML = rows.join('');
  }

  function fillAccountSelect() {
    $('#acctSel').innerHTML = accounts.list.map((a) => {
      const mark = a.status === 'failed' ? ' ✕' : a.status === 'passed' ? ' ✓' : '';
      return `<option value="${esc(a.id)}"${a.id === acct.id ? ' selected' : ''}>${esc(a.name)}${mark} · ${usd(A.balanceOf(a, trades))}</option>`;
    }).join('');
  }

  // ---------- Order dialog ----------
  let dlg = null; // { mode: 'new' | 'modify', t }
  function openOrderDialog(t) {
    if (!cur()) return;
    dlg = { mode: t ? 'modify' : 'new', t };
    const pend = t && t.status === 'pending';
    $('#odTitle').textContent = t ? `${pend ? 'Modify order' : 'Modify position'} #${String(t.id).slice(-7)}` : 'New Order';
    $('#odType').disabled = !!t;
    $('#odLots').disabled = !!t;
    $('#odType').value = t ? (t.orderType || 'market') : 'market';
    $('#odLots').value = t ? t.lots.toFixed(2) : $('#ocLots').value;
    $('#odPrice').value = pend ? t.orderPrice : fmtP(bid());
    $('#odSl').value = t && t.sl != null ? t.sl : '';
    $('#odTp').value = t && t.tp != null ? t.tp : '';
    $('#odPart').value = t && !pend ? t.lots.toFixed(2) : '';
    $('#odPartRow').classList.toggle('hidden', !t || pend);
    $('.sizer').classList.toggle('hidden', !!t);
    syncOrderType();
    $('#orderModal').classList.remove('hidden');
  }
  function syncOrderType() {
    const type = $('#odType').value;
    const pend = dlg && dlg.t ? dlg.t.status === 'pending' : type !== 'market';
    $('#odPriceRow').classList.toggle('hidden', !pend);
    const foot = $('#odFoot');
    if (dlg && dlg.t) {
      foot.innerHTML = `<div class="grow"></div>${pend ? '<button class="btn danger" data-act="cancel">Delete order</button>' : '<button class="btn danger" data-act="close">Close volume</button>'}<button class="btn primary" data-act="modify">Modify</button>`;
    } else if (type === 'market') {
      foot.innerHTML = '<button class="btn sell" data-act="sell">Sell by Market</button><div class="grow"></div><button class="btn buy" data-act="buy">Buy by Market</button>';
    } else {
      foot.innerHTML = `<div class="grow"></div><button class="btn primary" data-act="place">Place ${ORDER_NAMES[type]}</button>`;
    }
    updatePreview();
  }
  const numOrNull = (sel) => { const v = $(sel).value.trim(); return v === '' ? null : Number(v); };
  function updatePreview() {
    if (!dlg || !cur()) return;
    const t = dlg.t;
    const type = $('#odType').value;
    const lots = Number($('#odLots').value) || 0;
    const sl = numOrNull('#odSl'), tp = numOrNull('#odTp');
    const pendingType = t ? t.status === 'pending' : type !== 'market';
    const out = [];
    // A market order with a stop: show only the side that stop fits (below = buy).
    const sides = t ? [t.side] : type !== 'market' ? [type.startsWith('buy') ? 'buy' : 'sell'] : sl != null ? [sl < bid() ? 'buy' : 'sell'] : ['buy', 'sell'];
    for (const side of sides) {
      const entry = t && t.status === 'open' ? t.entry : pendingType ? Number($('#odPrice').value) : side === 'buy' ? ask() : bid();
      const margin = A.marginFor(lots, entry, acct.lev);
      let line = `<b>${side === 'buy' ? 'Buy' : 'Sell'}</b> ${lots.toFixed(2)} @ ${fmtP(entry)} · margin <b>${usd(margin)}</b>`;
      if (sl != null) {
        const risk = (side === 'buy' ? entry - sl : sl - entry) * lots * CONTRACT;
        line += ` · risk <b class="${risk > 0 ? 'down' : ''}">${usd(risk)}</b> (${((risk / balance()) * 100).toFixed(2)}%)`;
        if (tp != null && risk > 0) {
          const rew = (side === 'buy' ? tp - entry : entry - tp) * lots * CONTRACT;
          line += ` · reward <b class="up">${usd(rew)}</b> · R:R <b>1:${(rew / risk).toFixed(2)}</b>`;
        }
      } else if (!t || t.status !== 'open') line += ' · <span class="err">no stop loss</span>';
      out.push(line);
    }
    out.push(`Free margin ${usd(equity() - marginUsed())} · 1 lot = $100 per $1 move · leverage 1:${acct.lev}`);
    $('#odPreview').innerHTML = out.join('<br>');
  }
  function sizeByRisk() {
    const sl = numOrNull('#odSl');
    const type = $('#odType').value;
    if (sl == null) return toast('Enter a stop loss price first.');
    const side = type === 'market' ? (sl < bid() ? 'buy' : 'sell') : type.startsWith('buy') ? 'buy' : 'sell';
    const entry = type === 'market' ? (side === 'buy' ? ask() : bid()) : Number($('#odPrice').value);
    const dist = Math.abs(entry - sl);
    if (!(dist > 0)) return toast('The stop loss is at the entry price.');
    const want = (balance() * (Number($('#odRiskPct').value) || 0)) / 100;
    const lots = Math.max(0.01, Math.floor((want / (dist * CONTRACT)) * 100 + 1e-9) / 100);
    $('#odLots').value = lots.toFixed(2);
    updatePreview();
  }
  function orderAction(act) {
    const t = dlg && dlg.t;
    const sl = numOrNull('#odSl'), tp = numOrNull('#odTp');
    const lots = Number($('#odLots').value);
    let ok = false;
    if (act === 'buy' || act === 'sell') ok = marketOrder(act, lots, sl, tp);
    else if (act === 'place') ok = pendingOrder($('#odType').value, lots, Number($('#odPrice').value), sl, tp);
    else if (act === 'cancel') { cancelOrder(t); save(); refresh(true); ok = true; }
    else if (act === 'close') { closeVolume(t, Number($('#odPart').value)); ok = true; }
    else if (act === 'modify') {
      const se = modifyTrade(t, sl, tp, t.status === 'pending' ? Number($('#odPrice').value) : null);
      if (se) return toast(se);
      ok = true;
    }
    if (ok) closeModals();
  }
  // Change a position's or order's stops (and an order's price). Returns an error message, or null when done.
  function modifyTrade(t, sl, tp, price) {
    if (t.status === 'pending') {
      if (!(price > 0)) return 'Enter the order price.';
      const a = ask(), b = bid();
      const bad = { buy_limit: price >= a && 'below the ask', buy_stop: price <= a && 'above the ask', sell_limit: price <= b && 'above the bid', sell_stop: price >= b && 'below the bid' }[t.orderType];
      if (bad) return `${ORDER_NAMES[t.orderType]} price must be ${bad} (${fmtP(t.side === 'buy' ? a : b)}).`;
      const se = validStops(t.side, price, sl, tp);
      if (se) return se;
      t.orderPrice = round2(price);
    } else {
      const se = validStops(t.side, t.side === 'buy' ? bid() : ask(), sl, tp);
      if (se) return se;
      if (t.slPts == null && sl != null) t.slPts = round2(Math.abs(t.entry - sl));
    }
    t.sl = sl; t.tp = tp;
    log(`#${String(t.id).slice(-7)} modified: sl ${fmtP(sl)} tp ${fmtP(tp)}${t.status === 'pending' ? ` price ${fmtP(t.orderPrice)}` : ''}`);
    save(); refresh(true);
    return null;
  }

  // ---------- Account dialog ----------
  let editAcct = false;
  function openAcctDialog(edit, presetType) {
    editAcct = edit;
    const a = edit ? acct : null;
    $('#adTitle').textContent = edit ? `Account settings · ${acct.name}` : 'New practice account';
    $('#adType').innerHTML = Object.entries(A.TYPES).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join('');
    $('#adSize').innerHTML = A.SIZES.map((s) => `<option value="${s}">${usd(s).replace('.00', '')}</option>`).join('');
    $('#adType').value = a ? a.type : presetType || '2step-p1';
    $('#adSize').value = String(a ? a.start : presetType ? acct.start : 5000);
    $('#adSize').disabled = !!edit;
    fillTypeFields(a);
    $('#adName').value = a ? a.name : '';
    $('#adStartRow').classList.toggle('hidden', !!edit);
    if (!edit) $('#adStart').value = utcToInput(nowT() || m1[m1.length - 1][0], tz());
    $('#adReset').classList.toggle('hidden', !edit);
    $('#adSave').textContent = edit ? 'Save' : 'Open account';
    $('#acctModal').classList.remove('hidden');
  }
  function fillTypeFields(a) {
    const t = a || A.TYPES[$('#adType').value];
    $('#adLev').value = t.lev;
    $('#adTarget').value = t.target;
    $('#adDaily').value = t.daily;
    $('#adMax').value = t.max;
    $('#adDays').value = t.minDays;
    $('#adComm').value = a ? a.commission || 0 : 0;
  }
  function saveAcctDialog() {
    const vals = {
      type: $('#adType').value, lev: Math.max(1, Number($('#adLev').value) || 1),
      commission: Math.max(0, Number($('#adComm').value) || 0), target: Math.max(0, Number($('#adTarget').value) || 0),
      daily: Math.max(0, Number($('#adDaily').value) || 0), max: Math.max(0, Number($('#adMax').value) || 0),
      minDays: Math.max(0, Math.round(Number($('#adDays').value) || 0)),
    };
    const name = $('#adName').value.trim();
    if (editAcct) {
      if (positions().length && vals.lev !== acct.lev) return toast('Close open positions before changing leverage.');
      Object.assign(acct, vals);
      if (name) acct.name = name;
      if (acct.status === 'passed' && acct.target > 0 && balance() < acct.start * (1 + acct.target / 100)) acct.status = 'active';
      saveAccounts(true);
      fillAccountSelect();
      closeModals();
      refresh(true);
      return;
    }
    const start = zonedToUtc($('#adStart').value, tz());
    if (!(start > 0)) return toast('Pick the replay start date.');
    if (start < m1[0][0] || start > m1[m1.length - 1][0]) return toast(`Pick a date between ${fmtTime(m1[0][0])} and ${fmtTime(m1[m1.length - 1][0])}.`, 4000);
    stopLive();
    pause();
    rememberCursor(false);
    const a = A.newAccount({ type: vals.type, start: Number($('#adSize').value), lev: vals.lev, name: name || undefined, commission: vals.commission });
    Object.assign(a, vals, { cursorTime: m1[Math.max(0, indexBefore(start))][0] });
    accounts.list.push(a);
    accounts.active = a.id;
    acct = a;
    cursor = cursorFor(a);
    saveAccounts(true);
    fillAccountSelect();
    closeModals();
    journal = [];
    log(`Opened ${a.name}: leverage 1:${a.lev}`);
    rebuild();
  }
  function resetAccount() {
    const n = mine().filter(isTerm).length;
    if (!confirm(`Reset "${acct.name}"?\n\nThis permanently deletes its ${n} terminal trade${n === 1 ? '' : 's'} and orders and sets the balance back to ${usd(acct.start)}. Trades placed on the chart page are kept. This cannot be undone.`)) return;
    const ids = new Set(mine().filter(isTerm).map((t) => t.id));
    trades = trades.filter((t) => !ids.has(t.id));
    Object.assign(acct, { status: 'active', statusNote: '', statusTime: null, day: null });
    save();
    saveAccounts(true);
    closeModals();
    log('Account reset');
    refresh(true);
  }
  function switchAccount(id) {
    stopLive();
    pause();
    rememberCursor(false);
    accounts.active = id;
    acct = A.active(accounts);
    cursor = cursorFor(acct);
    saveAccounts(true);
    journal = [];
    fillAccountSelect();
    rebuild();
  }

  function closeModals() {
    $$('.modal').forEach((m) => m.classList.add('hidden'));
    dlg = null;
  }

  // ---------- Wiring ----------
  function wire() {
    $('#tfs').innerHTML = Object.keys(TF).map((k) => `<button data-tf="${k}" class="${k === tf ? 'on' : ''}">${k}</button>`).join('');
    $('#tfs').onclick = (e) => {
      const b = e.target.closest('[data-tf]');
      if (!b) return;
      tf = b.dataset.tf;
      localStorage.setItem('termTf', tf);
      $$('#tfs button').forEach((x) => x.classList.toggle('on', x === b));
      rebuild();
    };
    $('#acctSel').onchange = (e) => switchAccount(e.target.value);
    $('#btnNewAcct').onclick = () => openAcctDialog(false);
    $('#btnAcctSet').onclick = () => openAcctDialog(true);
    $('#adType').onchange = () => fillTypeFields(null);
    $('#adSave').onclick = saveAcctDialog;
    $('#adReset').onclick = resetAccount;
    $('#btnNewOrder').onclick = () => openOrderDialog(null);
    $('#ocBuy').onclick = () => marketOrder('buy', $('#ocLots').value);
    $('#ocSell').onclick = () => marketOrder('sell', $('#ocLots').value);
    $('#odType').onchange = syncOrderType;
    for (const s of ['#odLots', '#odPrice', '#odSl', '#odTp']) $(s).oninput = updatePreview;
    $('#odSize').onclick = sizeByRisk;
    $('#odFoot').onclick = (e) => { const b = e.target.closest('[data-act]'); if (b) orderAction(b.dataset.act); };
    $$('[data-close]').forEach((b) => { if (b.tagName === 'BUTTON' && b.closest('.modal')) b.onclick = closeModals; });
    $$('.modal').forEach((m) => m.addEventListener('mousedown', (e) => { if (e.target === m) closeModals(); }));

    $('#tab-trade').onclick = (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const find = (id) => trades.find((t) => String(t.id) === id);
      if (b.dataset.mod) openOrderDialog(find(b.dataset.mod));
      else if (b.dataset.close) { const t = find(b.dataset.close); if (t) closeVolume(t, t.lots); }
      else if (b.dataset.cancel) { const t = find(b.dataset.cancel); if (t) { cancelOrder(t); save(); refresh(true); } }
      else if (b.hasAttribute('data-closeall')) {
        for (const t of positions()) closeTrade(t, closePrice(t), nowT(), 'Manual close');
        save(); afterClose(); refresh(true);
      }
    };
    $$('.tab').forEach((b) => b.onclick = () => {
      $$('.tab').forEach((x) => x.classList.toggle('on', x === b));
      $$('.tabbody').forEach((x) => x.classList.toggle('hidden', x.id !== `tab-${b.dataset.tab}`));
      refresh(true);
    });

    $('#btnPlay').onclick = play;
    $('#btnStep').onclick = () => { stopLive(); pause(); step(); rememberCursor(true); };
    $('#btnLive').onclick = () => (live ? stopLive() : goLive());
    $('#btnBack').onclick = stepBack;
    $('#speed').onchange = () => { if (timer) { pause(); play(); } };
    $('#btnJump').onclick = () => jumpTo(zonedToUtc($('#jumpAt').value, tz()));

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') return closeModals();
      if (e.target.closest('input, select, textarea')) return;
      if (!$('#orderModal').classList.contains('hidden') || !$('#acctModal').classList.contains('hidden')) return;
      if (e.key === 'F9') { e.preventDefault(); openOrderDialog(null); }
      else if (e.code === 'Space') { e.preventDefault(); play(); }
      else if (e.key === 'ArrowRight' && e.shiftKey) { e.preventDefault(); $('#btnStep').click(); }
      else if (e.key === 'ArrowLeft' && e.shiftKey) { e.preventDefault(); stepBack(); }
    });
    // Keep the replay position when the tab is closed.
    window.addEventListener('pagehide', () => {
      rememberCursor(false);
      try { fetch('/api/accounts', { method: 'PUT', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify(accounts) }); } catch {}
    });
    setInterval(() => { if (!timer) syncFromServer(false); }, 3000);
  }

  async function init() {
    try {
      await loadState();
      await loadData();
    } catch (e) {
      $('#loading').textContent = 'Could not load data. Start the server with "npm start" and download data with "npm run fetch".';
      return;
    }
    if (!m1.length) { $('#loading').textContent = 'No price data yet. Run "npm run fetch" first.'; return; }
    $('#loading').classList.add('hidden');
    wire();
    fillAccountSelect();
    cursor = cursorFor(acct);
    $('#jumpAt').value = utcToInput(m1[cursor][0], tz());
    log(`${acct.name} · leverage 1:${acct.lev} · replay at ${fmtTime(nowT())}`);
    rebuild();
  }
  init();
})();
