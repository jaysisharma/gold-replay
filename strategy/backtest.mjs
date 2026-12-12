// Kill-zone liquidity sweep -> 5m CHoCH -> FVG limit entry, backtested on XAUUSD 1-minute data.
//
//   node strategy/backtest.mjs            -> writes strategy/report.html and strategy/trades.csv
//
// The rules are fixed in RULES below and were written BEFORE looking at any result.
// Everything is simulated bar by bar on 1-minute Dukascopy bid data: a decision at a
// given time only uses candles that had closed by then (no lookahead).
//
// RULES (main version)
//  1. Levels (New York time; trading day starts 17:00 NY):
//       PDH / PDL = previous trading day high / low,
//       Asia H / L = 20:00-24:00 NY range, London H / L = 02:00-05:00 NY range.
//     A level is only used if price has not already traded through it today before the kill zone.
//  2. Kill zones: London 02:00-05:00 NY (levels: PDH/PDL, Asia H/L) and
//     New York 07:00-10:00 NY (levels: PDH/PDL, Asia H/L, London H/L).
//  3. Sweep: a 5m candle trades beyond a level. The sweep extreme is the lowest low (or
//     highest high) since then.
//  4. CHoCH: within 12 candles (1 hour) of the sweep extreme, a 5m candle CLOSES beyond the
//     last swing high (low) that formed before the extreme (2-bar pivot, else the high/low
//     of the 6 candles before the extreme).
//  5. Entry: the newest fair value gap (>= 1.0 point) in the move from the extreme up to
//     3 candles after the CHoCH (the order is placed when the gap has formed). A limit order
//     at the gap's midpoint (50%, "consequent encroachment").
//  6. Stop: 1.0 point beyond the sweep extreme. Target: 2R. Risk must be 2-20 points.
//  7. The order is cancelled if not filled within 60 minutes, if price reaches the target
//     first, or if price hits the stop before the fill. One order per kill zone; no new order
//     while a trade is open. Open trades are closed at 16:50 NY.
//  8. Money: $5,000 start, 1% of current balance risked per trade, lots rounded down to
//     0.01 (1 lot = $100 per point), 0.3-point spread (buys fill at the ask, sells at the bid).
//     If stop and target are hit in the same minute, the stop counts.
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const OUT = path.join(ROOT, 'strategy');
const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;

const RULES = {
  start: 5000, riskPct: 1, spread: 0.3, usdPerPointPerLot: 100,
  rr: 2, entry: 'ce', minFvg: 1.0, stopBuffer: 1.0, minRisk: 2, maxRisk: 20,
  tf: 5, chochWithin: 12, pivotLookback: 36, fvgAfter: 3, expiryMin: 60, kz: ['London', 'NY'], htfFilter: false,
};

// ---------- Data ----------
const months = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/index.json'), 'utf8')).months;
const m1 = months.flatMap((m) => JSON.parse(fs.readFileSync(path.join(ROOT, `data/m1/${m}.json`), 'utf8')))
  .sort((a, b) => a[0] - b[0]);

const offCache = new Map();
const nyFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
function nyOffset(t) {
  const k = Math.floor(t / HOUR);
  if (!offCache.has(k)) {
    const p = Object.fromEntries(nyFmt.formatToParts(new Date(k * HOUR)).map((x) => [x.type, x.value]));
    offCache.set(k, Date.UTC(+p.year, p.month - 1, +p.day, +p.hour, +p.minute) - k * HOUR);
  }
  return offCache.get(k);
}
const nyLocal = (t) => t + nyOffset(t);
const nyHour = (t) => Math.floor((((nyLocal(t) % DAY) + DAY) % DAY) / HOUR) + ((((nyLocal(t) % HOUR) + HOUR) % HOUR) / HOUR);
const tradingDay = (t) => Math.floor((nyLocal(t) + 7 * HOUR) / DAY); // 17:00 NY -> next day

// 5-minute candles, each remembering its 1-minute index range.
const b5 = [];
for (let i = 0; i < m1.length; i++) {
  const r = m1[i];
  const t = Math.floor(r[0] / (5 * MIN)) * 5 * MIN;
  const last = b5[b5.length - 1];
  if (last && last.t === t) {
    last.h = Math.max(last.h, r[2]); last.l = Math.min(last.l, r[3]); last.c = r[4]; last.i1 = i;
  } else b5.push({ t, o: r[1], h: r[2], l: r[3], c: r[4], i0: i, i1: i });
}

const b1 = m1.map((r, i) => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4], i0: i, i1: i }));

// 4h candles on the 17:00 NY grid, for the optional trend filter.
const src = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
const findStructure = new Function(src.slice(src.indexOf('function findStructure'), src.indexOf("let bosSignature = ''")) + 'return findStructure;')();
function h4Start(t) {
  const off = nyOffset(t), size = 4 * HOUR, open = 17 * HOUR;
  return Math.floor((t + off - open) / size) * size + open - off;
}
const h4 = [];
for (const r of m1) {
  const t = h4Start(r[0]);
  const last = h4[h4.length - 1];
  if (last && last[0] === t) { last[2] = Math.max(last[2], r[2]); last[3] = Math.min(last[3], r[3]); last[4] = r[4]; }
  else h4.push([t, r[1], r[2], r[3], r[4]]);
}
function h4Bias(t) {
  // Closed 4h candles only (end <= t), last break of structure with swing length 5.
  let n = 0;
  while (n < h4.length && h4[n][0] + 4 * HOUR <= t) n++;
  const breaks = findStructure(h4.slice(Math.max(0, n - 400), n), 5);
  const last = breaks[breaks.length - 1];
  return last ? last.kind : null;
}

// ---------- Daily levels ----------
const days = new Map(); // tradingDay -> {hi, lo, asia:{hi,lo}, london:{hi,lo}}
for (const r of m1) {
  const d = tradingDay(r[0]);
  let x = days.get(d);
  if (!x) days.set(d, (x = { hi: -Infinity, lo: Infinity, asia: { hi: -Infinity, lo: Infinity }, london: { hi: -Infinity, lo: Infinity } }));
  x.hi = Math.max(x.hi, r[2]); x.lo = Math.min(x.lo, r[3]);
  const h = nyHour(r[0]);
  const s = h >= 20 ? x.asia : h >= 2 && h < 5 ? x.london : null;
  if (s) { s.hi = Math.max(s.hi, r[2]); s.lo = Math.min(s.lo, r[3]); }
}
const dayKeys = [...days.keys()].sort((a, b) => a - b);

// ---------- Simulation ----------
const funnel = {};
const F = (k) => { funnel[k] = (funnel[k] || 0) + 1; };
function run(rules) {
  const R = { ...RULES, ...rules };
  const B = R.tf === 1 ? b1 : b5;
  const barMs = R.tf * MIN;
  const trades = [];
  let balance = R.start;
  let busyUntil = -Infinity; // time the open trade closes
  let lastHtfT = -1, lastHtf = null;

  const kzWindows = [];
  for (let di = 1; di < dayKeys.length; di++) {
    const d = dayKeys[di], prev = days.get(dayKeys[di - 1]), cur = days.get(d);
    if (!prev || prev.hi === -Infinity) continue;
    for (const name of R.kz) {
      kzWindows.push({ d, name, h0: name === 'London' ? 2 : 7, h1: name === 'London' ? 5 : 10, prev, cur });
    }
  }

  // Index 5m candles by trading day + NY hour for quick kill-zone lookup.
  const byDay = new Map();
  B.forEach((b, i) => {
    const d = tradingDay(b.t);
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d).push(i);
  });

  for (const kz of kzWindows) {
    if (R.from && kz.d < tradingDay(R.from)) continue;
    if (R.to && kz.d >= tradingDay(R.to)) continue;
    const idxs = (byDay.get(kz.d) || []).filter((i) => { const h = nyHour(B[i].t); return h >= kz.h0 && h < kz.h1; });
    F('kill zones'); if (idxs.length < 5) { F('x no candles'); continue; }
    const kzStart = B[idxs[0]].t;
    if (busyUntil > kzStart) { F('x busy'); continue; }

    // Levels, keeping only those still intact from the day's open to the kill zone start.
    const dayIdx = byDay.get(kz.d);
    let dHi = -Infinity, dLo = Infinity;
    for (const i of dayIdx) { if (B[i].t >= kzStart) break; dHi = Math.max(dHi, B[i].h); dLo = Math.min(dLo, B[i].l); }
    const levels = [
      { name: 'PDH', side: 'h', price: kz.prev.hi }, { name: 'PDL', side: 'l', price: kz.prev.lo },
      { name: 'Asia H', side: 'h', price: kz.cur.asia.hi }, { name: 'Asia L', side: 'l', price: kz.cur.asia.lo },
    ];
    if (kz.name === 'NY') levels.push({ name: 'London H', side: 'h', price: kz.cur.london.hi }, { name: 'London L', side: 'l', price: kz.cur.london.lo });
    const live = levels.filter((lv) => Number.isFinite(lv.price) && (lv.side === 'h'
      ? (lv.name.startsWith('Asia') || lv.name.startsWith('London') ? true : dHi <= lv.price)
      : (lv.name.startsWith('Asia') || lv.name.startsWith('London') ? true : dLo >= lv.price)));
    // Session ranges are the day's own highs/lows of that window; they must still be intact
    // between the end of their session and the kill zone.
    for (const lv of live) {
      if (!lv.name.startsWith('Asia') && !lv.name.startsWith('London')) continue;
      const endH = lv.name.startsWith('Asia') ? 24 : 5;
      for (const i of dayIdx) {
        const b = B[i];
        if (b.t >= kzStart) break;
        const h = nyHour(b.t);
        const after = endH === 24 ? h < 17 : h >= 5 && h < 17; // between the session's end and the kill zone
        if (after && (lv.side === 'h' ? b.h > lv.price : b.l < lv.price)) { lv.dead = true; break; }
      }
    }
    const intact = live.filter((lv) => !lv.dead);
    if (!intact.length) { F('x no intact level'); continue; }

    const sweep = { l: null, h: null }; // {ext, extIdx, level}
    const pending = []; // CHoCH seen, waiting for an FVG: {bull, sw, chochIdx}
    let order = null;
    const lastIdx = idxs[idxs.length - 1];
    const tryOrder = (p, i) => {
      const { bull, sw } = p;
      const b = B[i];
      let fvg = null;
      for (let k = i; k >= sw.extIdx + 2; k--) {
        const gap = bull ? B[k].l - B[k - 2].h : B[k - 2].l - B[k].h;
        if (gap >= R.minFvg) { fvg = bull ? { lo: B[k - 2].h, hi: B[k].l } : { lo: B[k].h, hi: B[k - 2].l }; break; }
      }
      if (!fvg) return i - p.chochIdx >= R.fvgAfter ? 'drop' : 'wait';
      // Price must not already have run back through the far side of the stop area.
      if (R.htfFilter) {
        const t = b.t + barMs;
        if (t !== lastHtfT) { lastHtf = h4Bias(t); lastHtfT = t; }
        if (lastHtf !== (bull ? 'bull' : 'bear')) { F('x htf filter'); return 'drop'; }
      }
      const entry = R.entry === 'ce' ? (fvg.lo + fvg.hi) / 2 : bull ? fvg.hi : fvg.lo;
      const stop = bull ? sw.ext - R.stopBuffer : sw.ext + R.stopBuffer + R.spread;
      const risk = bull ? entry - stop : stop - entry;
      if (risk < R.minRisk || risk > R.maxRisk) { F(risk < R.minRisk ? 'x risk small' : 'x risk big'); return 'drop'; }
      order = {
        side: bull ? 'buy' : 'sell', entry, stop, risk, target: bull ? entry + R.rr * risk : entry - R.rr * risk,
        placed: b.t + barMs, startM1: b.i1 + 1, kz: kz.name, level: sw.level, sweepExt: sw.ext, fvg,
      };
      return 'order';
    };
    for (const i of idxs.concat(Array.from({ length: R.fvgAfter }, (_, k) => lastIdx + 1 + k).filter((k) => k < B.length))) {
      const b = B[i];
      // Setups waiting for their FVG.
      for (let q = pending.length - 1; q >= 0; q--) {
        const res = tryOrder(pending[q], i);
        if (res !== 'wait') { if (res === 'drop' && !order) F('x no fvg'); pending.splice(q, 1); }
        if (order) break;
      }
      if (order) break;
      if (i > lastIdx) continue; // after the kill zone: only finish pending setups
      for (const side of ['l', 'h']) {
        const sw = sweep[side];
        const beyond = intact.filter((lv) => lv.side === side && (side === 'l' ? b.l < lv.price : b.h > lv.price));
        if (beyond.length) {
          if (!sw) F('sweep');
          if (!sw) sweep[side] = { ext: side === 'l' ? b.l : b.h, extIdx: i, level: beyond.map((x) => x.name).join('+') };
        }
        const s2 = sweep[side];
        if (s2 && (side === 'l' ? b.l < s2.ext : b.h > s2.ext)) { s2.ext = side === 'l' ? b.l : b.h; s2.extIdx = i; }
      }
      // CHoCH check for each active sweep.
      for (const side of ['l', 'h']) {
        const sw = sweep[side];
        if (!sw || i === sw.extIdx) continue;
        if (i - sw.extIdx > R.chochWithin) { sweep[side] = null; continue; }
        const bull = side === 'l';
        // Last 2-bar pivot before the extreme (confirmed by bars up to the extreme).
        let ref = null;
        for (let p = sw.extIdx - 3; p >= Math.max(2, sw.extIdx - R.pivotLookback); p--) {
          const v = bull ? B[p].h : B[p].l;
          const ok = bull
            ? v > B[p - 1].h && v > B[p - 2].h && v >= B[p + 1].h && v >= B[p + 2].h
            : v < B[p - 1].l && v < B[p - 2].l && v <= B[p + 1].l && v <= B[p + 2].l;
          if (ok) { ref = v; break; }
        }
        if (ref == null) {
          const seg = B.slice(Math.max(0, sw.extIdx - 6), sw.extIdx);
          ref = bull ? Math.max(...seg.map((x) => x.h)) : Math.min(...seg.map((x) => x.l));
        }
        if (!(bull ? b.c > ref : b.c < ref)) continue;
        F('choch');
        sweep[side] = null;
        const p = { bull, sw, chochIdx: i };
        const res = tryOrder(p, i);
        if (res === 'wait') pending.push(p);
        else if (res === 'drop' && !order) F('x no fvg');
        if (order) break;
      }
      if (order) break;
    }
    if (!order) continue;

    // Fill the limit order on 1-minute data.
    const s = R.spread;
    const long = order.side === 'buy';
    let fillI = -1;
    for (let j = order.startM1; j < m1.length && m1[j][0] < order.placed + R.expiryMin * MIN; j++) {
      const [, , h, l] = m1[j];
      const askL = l + s, askH = h + s;
      if (long ? l <= order.stop : askH >= order.stop) break;            // stop hit first: setup failed
      if (long ? askL <= order.entry : h >= order.entry) { fillI = j; break; }
      if (long ? h >= order.target : askL <= order.target) break;        // ran to target without us
    }
    if (fillI < 0) { F('x not filled'); busyUntil = order.placed + R.expiryMin * MIN; continue; }

    const tr = manage(order, fillI, R, balance);
    if (!tr) continue; // ran past the end of the data
    balance = tr.balance;
    busyUntil = tr.exitT;
    trades.push(tr);
  }
  return { rules: R, trades, final: balance };
}

// Manage a filled trade on 1-minute data: stop, target, or close at 16:50 New York.
// 1% of the balance at fill time is risked; lots rounded down to 0.01.
function manage(order, fillI, R, balance) {
  const s = R.spread;
  const long = order.side === 'buy';
  const lots = Math.max(0.01, Math.floor((balance * R.riskPct / 100) / (order.risk * R.usdPerPointPerLot) * 100 + 1e-9) / 100);
  let exit = null, exitT = null, reason = null, mfe = 0, mae = 0;
  const entryT = m1[fillI][0];
  const day = tradingDay(entryT);
  for (let j = fillI; j < m1.length; j++) {
    const [t, o, h, l] = m1[j];
    if (tradingDay(t) !== day || (nyHour(t) >= 16 + 50 / 60 && nyHour(t) < 17)) {
      exit = long ? m1[j - 1][4] : m1[j - 1][4] + s; exitT = m1[j - 1][0] + MIN; reason = 'Time (16:50 NY)'; break;
    }
    const fav = long ? h - order.entry : order.entry - (l + s);
    const adv = long ? order.entry - l : (h + s) - order.entry;
    mfe = Math.max(mfe, fav); mae = Math.max(mae, adv);
    if (long ? l <= order.stop : h + s >= order.stop) {
      exit = j === fillI ? order.stop : long ? Math.min(o, order.stop) : Math.max(o + s, order.stop);
      exitT = t + MIN; reason = 'Stop loss'; break;
    }
    if (j > fillI && (long ? h >= order.target : l + s <= order.target)) {
      exit = long ? Math.max(o, order.target) : Math.min(o + s, order.target);
      exitT = t + MIN; reason = 'Take profit'; break;
    }
  }
  if (exit == null) return null;
  const pts = long ? exit - order.entry : order.entry - exit;
  const pnl = +(pts * lots * R.usdPerPointPerLot).toFixed(2);
  return {
    ...order, entryT, exitT, exit, reason, lots, pts: +pts.toFixed(2), r: +(pts / order.risk).toFixed(2), pnl,
    balance: +(balance + pnl).toFixed(2),
    riskUsd: +(lots * order.risk * R.usdPerPointPerLot).toFixed(2), mfeR: +(mfe / order.risk).toFixed(2), maeR: +(mae / order.risk).toFixed(2),
    minutes: Math.round((exitT - entryT) / MIN),
  };
}

// Market order at the open of 1-minute bar j: buys pay the spread.
function marketOrder(side, j, stop, R, extra) {
  const long = side === 'buy';
  const entry = long ? m1[j][1] + R.spread : m1[j][1];
  const risk = long ? entry - stop : stop - entry;
  if (!(risk >= R.minRisk && risk <= R.maxRisk)) return null;
  return { side, entry, stop, risk, target: long ? entry + R.rr * risk : entry - R.rr * risk, placed: m1[j][0], ...extra };
}

// Two simple, well-known gold day-trading setups, for comparison with the SMC model.
//  'fade' (session sweep fade, a simple "Judas swing"): in London 02-05 NY the Asia range,
//         in New York 07-10 NY the London range. A 5m candle trades beyond the range and
//         CLOSES back inside -> enter against it at the next open; stop 1 point beyond the
//         most extreme price of the move; target 2R.
//  'orb'  (New York opening-range breakout): range = 08:00-08:30 NY (around the COMEX open).
//         First 5m close beyond it before 11:00 -> enter with it at the next open; stop at the
//         other side of the range; target 2R.
function runSimple(rules) {
  const R = { ...RULES, ...rules };
  const trades = [];
  let balance = R.start, busyUntil = -Infinity;
  const byDay = new Map();
  b5.forEach((b, i) => { const d = tradingDay(b.t); if (!byDay.has(d)) byDay.set(d, []); byDay.get(d).push(i); });
  for (const d of dayKeys) {
    if (R.from && d < tradingDay(R.from)) continue;
    if (R.to && d >= tradingDay(R.to)) continue;
    const idx = byDay.get(d) || [];
    const hourOf = (i) => nyHour(b5[i].t);
    const windows = R.kind === 'orb'
      ? [{ name: 'NY ORB', r0: 8, r1: 8.5, t0: 8.5, t1: 11 }]
      : [{ name: 'London', r0: 20, r1: 24, t0: 2, t1: 5 }, { name: 'NY', r0: 2, r1: 5, t0: 7, t1: 10 }];
    for (const w of windows) {
      const rng = idx.filter((i) => { const h = hourOf(i); return w.r0 === 20 ? h >= 20 : h >= w.r0 && h < w.r1; });
      const trade = idx.filter((i) => { const h = hourOf(i); return h >= w.t0 && h < w.t1; });
      if (rng.length < 3 || trade.length < 3) continue;
      if (busyUntil > b5[trade[0]].t) continue;
      const hi = Math.max(...rng.map((i) => b5[i].h)), lo = Math.min(...rng.map((i) => b5[i].l));
      let order = null, ext = { h: -Infinity, l: Infinity };
      for (const i of trade) {
        const b = b5[i];
        const j = b.i1 + 1;
        if (j >= m1.length) break;
        ext.h = Math.max(ext.h, b.h); ext.l = Math.min(ext.l, b.l);
        if (R.kind === 'orb') {
          if (b.c > hi) order = marketOrder('buy', j, lo, R, { kz: w.name, level: 'Range high' });
          else if (b.c < lo) order = marketOrder('sell', j, hi + R.spread, R, { kz: w.name, level: 'Range low' });
          if (b.c > hi || b.c < lo) break; // only the first breakout counts
        } else {
          if (ext.h > hi && b.c < hi && b.c > lo) { order = marketOrder('sell', j, ext.h + R.stopBuffer + R.spread, R, { kz: w.name, level: `${w.name === 'London' ? 'Asia' : 'London'} H` }); if (order) break; }
          if (ext.l < lo && b.c > lo && b.c < hi) { order = marketOrder('buy', j, ext.l - R.stopBuffer, R, { kz: w.name, level: `${w.name === 'London' ? 'Asia' : 'London'} L` }); if (order) break; }
        }
      }
      if (!order) continue;
      if (R.htfFilter && h4Bias(order.placed) !== (order.side === 'buy' ? 'bull' : 'bear')) continue;
      const tr = manage(order, m1.findIndex((r) => r[0] === order.placed), R, balance);
      if (!tr) continue;
      balance = tr.balance; busyUntil = tr.exitT; trades.push(tr);
    }
  }
  return { rules: R, trades, final: balance };
}

// Random entries: random side at random minutes of the kill zones, 8-point stop, 2R.
// A check of the simulator (no edge should give about 33% wins and a little under 0R).
function runRandom(rr = RULES.rr) {
  const RR = { ...RULES, rr };
  let seed = 11; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const all = [];
  for (let rep = 0; rep < 20; rep++) {
    let bal = RULES.start;
    for (let j = 0; j < m1.length; j += 1) {
      const h = nyHour(m1[j][0]);
      if (!((h >= 2 && h < 5) || (h >= 7 && h < 10)) || rnd() > 1 / 120) continue;
      const side = rnd() < 0.5 ? 'buy' : 'sell';
      const e = side === 'buy' ? m1[j][1] + RULES.spread : m1[j][1];
      const o = marketOrder(side, j, side === 'buy' ? e - 8 : e + 8, RR, { kz: 'rnd', level: '' });
      const tr = o && manage(o, j, RR, bal);
      if (tr) { all.push(tr); bal = tr.balance; j = m1.findIndex((r, k) => k > j && r[0] >= tr.exitT); if (j < 0) break; }
    }
  }
  return all;
}

// ---------- Statistics ----------
function stats(trades, start) {
  const n = trades.length;
  const wins = trades.filter((t) => t.pnl > 0), losses = trades.filter((t) => t.pnl <= 0);
  const grossW = wins.reduce((a, t) => a + t.pnl, 0), grossL = -losses.reduce((a, t) => a + t.pnl, 0);
  let peak = start, maxDd = 0, maxDdPct = 0, eq = start, streak = 0, maxLs = 0, wstreak = 0, maxWs = 0;
  for (const t of trades) {
    eq += t.pnl; peak = Math.max(peak, eq);
    maxDd = Math.max(maxDd, peak - eq); maxDdPct = Math.max(maxDdPct, (peak - eq) / peak * 100);
    if (t.pnl <= 0) { streak++; wstreak = 0; } else { wstreak++; streak = 0; }
    maxLs = Math.max(maxLs, streak); maxWs = Math.max(maxWs, wstreak);
  }
  const avg = (a, f) => (a.length ? a.reduce((s, t) => s + f(t), 0) / a.length : 0);
  const end = start + trades.reduce((a, t) => a + t.pnl, 0);
  return {
    n, wins: wins.length, losses: losses.length, winRate: n ? wins.length / n * 100 : 0,
    net: end - start, end, ret: (end / start - 1) * 100,
    pf: grossL ? grossW / grossL : wins.length ? Infinity : 0,
    avgR: avg(trades, (t) => t.r), totR: trades.reduce((a, t) => a + t.r, 0),
    avgWinR: avg(wins, (t) => t.r), avgLossR: avg(losses, (t) => t.r),
    avgWin: avg(wins, (t) => t.pnl), avgLoss: avg(losses, (t) => t.pnl),
    maxDd, maxDdPct, maxLs, maxWs,
    avgRisk: avg(trades, (t) => t.risk), avgLots: avg(trades, (t) => t.lots), avgMin: avg(trades, (t) => t.minutes),
    avgMfe: avg(trades, (t) => t.mfeR),
    best: trades.reduce((a, t) => (!a || t.pnl > a.pnl ? t : a), null), worst: trades.reduce((a, t) => (!a || t.pnl < a.pnl ? t : a), null),
    breakevenWin: n ? 1 / (1 + (avg(wins, (t) => t.r) || 2)) * 100 : 0,
  };
}

// Bootstrap: draw the same number of trades at random (with repeats) from the real results,
// 5,000 times. Shows the range of outcomes the same edge could have produced.
function monteCarlo(trades, start, riskPct, runs = 5000) {
  const rs = trades.map((t) => t.r);
  const finals = [], dds = [];
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let k = 0; k < runs; k++) {
    const a = rs.map(() => rs[Math.floor(rnd() * rs.length)]);
    let eq = start, peak = start, dd = 0;
    for (const r of a) { eq *= 1 + (riskPct / 100) * r; peak = Math.max(peak, eq); dd = Math.max(dd, (peak - eq) / peak * 100); }
    finals.push(eq); dds.push(dd);
  }
  finals.sort((x, y) => x - y); dds.sort((x, y) => x - y);
  const q = (arr, p) => arr[Math.floor(p * (arr.length - 1))];
  return { p5: q(finals, 0.05), p50: q(finals, 0.5), p95: q(finals, 0.95), dd95: q(dds, 0.95), lossChance: finals.filter((f) => f < start).length / runs * 100 };
}

const groupBy = (arr, f) => arr.reduce((m, x) => (m.get(f(x)) ? m.get(f(x)).push(x) : m.set(f(x), [x]), m), new Map());
const monthKey = (t) => new Date(nyLocal(t)).toISOString().slice(0, 7);

// ---------- Run ----------
const VERSION_B = { tf: 1, chochWithin: 60, pivotLookback: 180, fvgAfter: 3, minFvg: 0.5 };
if (process.env.DEV) {
  // Development check: Jul-Sep only, to choose a version before looking at Oct-Dec.
  const to = Date.UTC(2026, 9, 1);
  for (const [name, r, fn] of [['A: SMC, 5m confirmation', {}, run], ['B: SMC, 1m confirmation', VERSION_B, run],
    ['C: session sweep fade', { kind: 'fade' }, runSimple], ['D: NY opening-range breakout', { kind: 'orb', maxRisk: 25 }, runSimple],
    ['A + 4H trend', { htfFilter: true }, run], ['B + 4H trend', { ...VERSION_B, htfFilter: true }, run],
    ['C + 4H trend', { kind: 'fade', htfFilter: true }, runSimple], ['D + 4H trend', { kind: 'orb', maxRisk: 25, htfFilter: true }, runSimple]]) {
    for (const k in funnel) delete funnel[k];
    const x = fn({ ...r, to });
    const st = stats(x.trades, RULES.start);
    console.log(name, `trades ${st.n} win ${st.winRate.toFixed(0)}% PF ${st.pf.toFixed(2)} R ${st.totR.toFixed(1)} end ${st.end.toFixed(2)} DD ${st.maxDdPct.toFixed(1)}%`, JSON.stringify(funnel));
  }
  process.exit(0);
}
const CANDIDATES = [
  ['A · SMC model, 5m confirmation', {}, run],
  ['B · SMC model, 1m confirmation', VERSION_B, run],
  ['C · Session sweep fade', { kind: 'fade' }, runSimple],
  ['D · NY opening-range breakout', { kind: 'orb', maxRisk: 25 }, runSimple],
  ['A + 4H trend filter', { htfFilter: true }, run],
  ['B + 4H trend filter', { ...VERSION_B, htfFilter: true }, run],
  ['C + 4H trend filter', { kind: 'fade', htfFilter: true }, runSimple],
  ['D + 4H trend filter', { kind: 'orb', maxRisk: 25, htfFilter: true }, runSimple],
];
// The detailed report is for B: your sweep -> CHoCH -> FVG model the way it is usually traded
// (5m sweep, 1m entry). Version A is the same on 5m but only found 8 trades in 5 months.
const MAIN_NAME = 'B · SMC model, 1m confirmation';
if (process.env.WINRATE) {
  // Win rate vs target size, on July-September only (development data).
  const to = Date.UTC(2026, 9, 1);
  const rows = [];
  for (const [name, r, fn] of CANDIDATES) for (const rr of [0.5, 0.75, 1, 2]) {
    const st = stats(fn({ ...r, rr, to }).trades, RULES.start);
    rows.push(`${name.padEnd(32)} target ${String(rr).padEnd(4)}R  trades ${String(st.n).padStart(3)}  win ${st.winRate.toFixed(0).padStart(3)}%  need ${(100 / (1 + rr)).toFixed(0)}%+  avg R ${st.avgR.toFixed(3).padStart(6)}  PF ${st.pf.toFixed(2)}`);
  }
  console.log(rows.join('\n'));
  const rnd = stats(runRandom(0.5), RULES.start);
  console.log(`\nRandom entries, 0.5R target: ${rnd.n} trades, win ${rnd.winRate.toFixed(1)}%, avg R ${rnd.avgR.toFixed(3)}`);
  const split = Date.UTC(2026, 9, 1);
  for (const rr of [0.5]) {
    const full = runSimple({ kind: 'orb', maxRisk: 25, rr }).trades;
    for (const [nm, list] of [['Jul-Sep', full.filter((t) => t.entryT < split)], ['Oct-Dec (validation)', full.filter((t) => t.entryT >= split)], ['All', full]]) {
      const st = stats(list, RULES.start);
      console.log(`ORB 0.5R ${nm.padEnd(22)} trades ${st.n} win ${st.winRate.toFixed(1)}% avg R ${st.avgR.toFixed(3)} PF ${st.pf.toFixed(2)} total R ${st.totR.toFixed(1)}`);
    }
  }
  process.exit(0);
}
const main = run(VERSION_B);
if (process.env.DEBUG) { console.log(funnel); process.exit(0); }
const S = stats(main.trades, RULES.start);
const mc = monteCarlo(main.trades, RULES.start, RULES.riskPct);
const splitT = Date.UTC(2026, 9, 1); // Oct 1: first half Jul-Sep, second half Oct-Dec
const halves = [
  ['Jul–Sep (first half)', main.trades.filter((t) => t.entryT < splitT)],
  ['Oct–Dec (second half)', main.trades.filter((t) => t.entryT >= splitT)],
];
const splitDay = Date.UTC(2026, 9, 1);
const variants = CANDIDATES.map(([name, r, fn]) => {
  const full = fn(r);
  const h1 = stats(full.trades.filter((t) => t.entryT < splitDay), RULES.start);
  const h2 = stats(full.trades.filter((t) => t.entryT >= splitDay), RULES.start);
  return [name, stats(full.trades, RULES.start), h1, h2];
});
const randomTrades = runRandom();
// Win rate vs target size: the same entries with smaller targets win more often but earn less per win.
const WR_ROWS = [];
for (const [name, r, fn] of [['Random entries (no edge)', null, null], ['D · NY opening-range breakout', { kind: 'orb', maxRisk: 25 }, runSimple], ['C + 4H trend filter', { kind: 'fade', htfFilter: true }, runSimple]]) {
  for (const rr of [0.5, 1, 2]) {
    const list = fn ? fn({ ...r, rr }).trades : runRandom(rr);
    const h1 = stats(list.filter((t) => t.entryT < splitDay), RULES.start), h2 = stats(list.filter((t) => t.entryT >= splitDay), RULES.start), st = stats(list, RULES.start);
    WR_ROWS.push([name, rr, st, h1, h2, !fn]);
  }
}
const RS = stats(randomTrades, RULES.start);

const first = m1[0][0], lastT = m1[m1.length - 1][0];
const goldMove = { from: m1[0][1], to: m1[m1.length - 1][4] };

// ---------- Console summary ----------
const usd = (v, sign) => (sign && v >= 0 ? '+' : v < 0 ? '−' : '') + '$' + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const f2 = (v) => (v === Infinity ? '∞' : v.toFixed(2));
console.log(`Data: ${new Date(first).toISOString().slice(0, 10)} → ${new Date(lastT).toISOString().slice(0, 10)}`);
console.log(`Trades ${S.n} | win ${S.winRate.toFixed(1)}% | PF ${f2(S.pf)} | avg R ${S.avgR.toFixed(2)} | total R ${S.totR.toFixed(1)}`);
console.log(`$5,000 → ${usd(S.end)} (${S.ret >= 0 ? '+' : ''}${S.ret.toFixed(1)}%) | max DD ${usd(S.maxDd)} (${S.maxDdPct.toFixed(1)}%) | longest losing streak ${S.maxLs}`);
console.log(`Monte Carlo: 5% ${usd(mc.p5)} | median ${usd(mc.p50)} | 95% ${usd(mc.p95)} | 95th pct DD ${mc.dd95.toFixed(1)}% | chance of loss ${mc.lossChance.toFixed(1)}%`);
for (const [name, list] of halves) { const h = stats(list, RULES.start); console.log(`${name}: ${h.n} trades, win ${h.winRate.toFixed(0)}%, PF ${f2(h.pf)}, total R ${h.totR.toFixed(1)}`); }
console.log(`Random entries: ${RS.n} trades, win ${RS.winRate.toFixed(1)}%, avg R ${RS.avgR.toFixed(3)}`);
for (const [name, v] of variants) console.log(`  ${name.padEnd(34)} ${String(v.n).padStart(4)} trades  win ${v.winRate.toFixed(0).padStart(3)}%  PF ${f2(v.pf).padStart(5)}  R ${v.totR.toFixed(1).padStart(6)}  end ${usd(v.end)}  DD ${v.maxDdPct.toFixed(1)}%`);

// ---------- Files ----------
fs.mkdirSync(OUT, { recursive: true });
const iso = (t) => new Date(t).toISOString().replace('T', ' ').slice(0, 16);
const csvHead = 'entry_utc,exit_utc,kill_zone,level_swept,side,entry,stop,target,risk_pts,lots,risk_usd,exit,reason,points,R,pnl_usd,balance,best_R,worst_R,minutes';
fs.writeFileSync(path.join(OUT, 'trades.csv'), [csvHead, ...main.trades.map((t) => [iso(t.entryT), iso(t.exitT), t.kz, `"${t.level}"`, t.side,
  t.entry.toFixed(2), t.stop.toFixed(2), t.target.toFixed(2), t.risk.toFixed(2), t.lots, t.riskUsd, t.exit.toFixed(2), t.reason, t.pts, t.r, t.pnl, t.balance, t.mfeR, t.maeR, t.minutes].join(','))].join('\n'));

const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const cls = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : '');
function equitySvg(trades) {
  const W = 900, H = 260, P = 74;
  const pts = [RULES.start, ...trades.map((t) => t.balance)];
  const lo = Math.min(...pts), hi = Math.max(...pts);
  const x = (i) => P + (i / Math.max(1, pts.length - 1)) * (W - P - 10);
  const y = (v) => 10 + (1 - (v - lo) / (hi - lo || 1)) * (H - 40);
  let peak = pts[0];
  const ddArea = pts.map((v, i) => { peak = Math.max(peak, v); return [x(i), y(peak), y(v)]; });
  const ticks = [lo, (lo + hi) / 2, hi];
  return `<svg viewBox="0 0 ${W} ${H}" class="eq">
    ${ticks.map((v) => `<line x1="${P}" x2="${W - 10}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${P - 6}" y="${y(v) + 4}" text-anchor="end">${usd(Math.round(v)).replace(".00", "")}</text>`).join('')}
    <line x1="${P}" x2="${W - 10}" y1="${y(RULES.start)}" y2="${y(RULES.start)}" class="base"/>
    <polygon class="dd" points="${ddArea.map(([px, py]) => `${px},${py}`).join(' ')} ${ddArea.slice().reverse().map(([px, , pv]) => `${px},${pv}`).join(' ')}"/>
    <polyline class="line" points="${pts.map((v, i) => `${x(i)},${y(v)}`).join(' ')}"/>
    <text x="${P}" y="${H - 8}">Trade 1</text><text x="${W - 10}" y="${H - 8}" text-anchor="end">Trade ${trades.length}</text>
  </svg>`;
}
function table(rows, head) {
  return `<table><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}
const groupRows = (groups) => [...groups].map(([k, list]) => { const g = stats(list, RULES.start); return [esc(k), g.n, `${g.winRate.toFixed(0)}%`, f2(g.pf), `<span class="${cls(g.totR)}">${g.totR >= 0 ? '+' : ''}${g.totR.toFixed(1)}R</span>`, `<span class="${cls(g.net)}">${usd(g.net, true)}</span>`]; });
const gHead = ['', 'Trades', 'Win rate', 'Profit factor', 'Total R', 'P&L'];
const card = (label, val, c = '', sub = '') => `<div class="card"><span>${label}</span><b class="${c}">${val}</b>${sub ? `<small>${sub}</small>` : ''}</div>`;

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Strategy backtest · XAUUSD</title>
<style>
  :root { --bg:#131722; --panel:#1e222d; --line:#2a2e39; --text:#d1d4dc; --muted:#8b8f9a; --up:#26a69a; --down:#ef5350; --blue:#2962ff; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--text); font:14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  main { max-width: 1100px; margin: 0 auto; padding: 28px 20px 60px; }
  h1 { font-size: 22px; margin: 0 0 4px; } h2 { font-size: 16px; margin: 32px 0 10px; }
  p, li { color: #b8bcc6; } .muted { color: var(--muted); }
  .cards { display:grid; grid-template-columns: repeat(auto-fill, minmax(165px,1fr)); gap:10px; margin-top:18px; }
  .card { background:var(--panel); border:1px solid var(--line); border-radius:6px; padding:10px 12px; }
  .card span { display:block; font-size:12px; color:var(--muted); } .card b { font-size:20px; font-variant-numeric: tabular-nums; } .card small { display:block; color:var(--muted); font-size:11px; }
  .up { color: var(--up); } .down { color: var(--down); }
  .panel { background:var(--panel); border:1px solid var(--line); border-radius:6px; padding:14px; }
  svg.eq { width:100%; height:auto; display:block; } svg text { fill: var(--muted); font-size: 11px; }
  .grid { stroke: var(--line); } .base { stroke: #555; stroke-dasharray: 4 4; } .line { fill:none; stroke: var(--blue); stroke-width: 2; } .dd { fill: rgba(239,83,80,.18); }
  table { width:100%; border-collapse: collapse; font-size: 13px; font-variant-numeric: tabular-nums; }
  th { text-align:left; color:var(--muted); font-weight:400; border-bottom:1px solid var(--line); padding:5px 8px; white-space: nowrap; }
  td { border-bottom:1px solid var(--line); padding:5px 8px; }
  .two { display:grid; grid-template-columns: repeat(auto-fit, minmax(320px,1fr)); gap: 14px; }
  .scroll { max-height: 460px; overflow:auto; }
  .note { border-left: 3px solid #f0b90b; padding: 8px 12px; background: rgba(240,185,11,.06); }
  ol li { margin-bottom: 4px; }
</style></head><body><main>
<h1>Gold strategy backtest</h1>
<div class="muted" style="margin-bottom:6px">Main strategy: ${esc(MAIN_NAME)} — kill-zone liquidity sweep → CHoCH → FVG limit entry</div>
<div class="muted">XAUUSD · Dukascopy 1-minute data ${iso(first).slice(0, 10)} to ${iso(lastT).slice(0, 10)} (about 5 months) · $5,000 start · 1% risk per trade · simulated, not live</div>

<div class="cards">
  ${card('Final balance', usd(S.end), cls(S.net), `from $5,000.00`)}
  ${card('Net profit', usd(S.net, true), cls(S.net), `${S.ret >= 0 ? '+' : ''}${S.ret.toFixed(1)}% return`)}
  ${card('Trades', S.n, '', `${S.wins} wins · ${S.losses} losses`)}
  ${card('Win rate', `${S.winRate.toFixed(1)}%`, '', `break-even at about ${S.breakevenWin.toFixed(0)}%`)}
  ${card('Risk : reward', `1 : ${RULES.rr}`, '', `realised avg win ${S.avgWinR.toFixed(2)}R / loss ${S.avgLossR.toFixed(2)}R`)}
  ${card('Profit factor', f2(S.pf), S.pf >= 1 ? 'up' : 'down', 'gross profit ÷ gross loss')}
  ${card('Expectancy', `${S.avgR >= 0 ? '+' : ''}${S.avgR.toFixed(2)}R`, cls(S.avgR), `per trade · total ${S.totR >= 0 ? '+' : ''}${S.totR.toFixed(1)}R`)}
  ${card('Max drawdown', `−${S.maxDdPct.toFixed(1)}%`, 'down', `${usd(S.maxDd)} from the peak`)}
  ${card('Longest losing streak', S.maxLs, '', `longest winning streak ${S.maxWs}`)}
  ${card('Avg win / avg loss', `${usd(S.avgWin)} / ${usd(S.avgLoss)}`)}
  ${card('Avg stop', `${S.avgRisk.toFixed(1)} pts`, '', `${S.avgLots.toFixed(2)} lots on average`)}
  ${card('Avg time in trade', S.avgMin >= 60 ? `${(S.avgMin / 60).toFixed(1)} h` : `${Math.round(S.avgMin)} min`, '', `trades ran ${S.avgMfe.toFixed(2)}R in your favour on average`)}
</div>

<h2>Equity curve</h2>
<div class="panel">${equitySvg(main.trades)}<div class="muted">Blue = balance after each trade. Red shading = drawdown from the last peak. Dashed line = $5,000 start.</div></div>

<h2>Is it luck? Two checks</h2>
<div class="two">
  <div class="panel"><b>Split test</b> <span class="muted">(same rules, each half on its own, from $5,000)</span>
    ${table(halves.map(([k, list]) => { const g = stats(list, RULES.start); return [k, g.n, `${g.winRate.toFixed(0)}%`, f2(g.pf), `<span class="${cls(g.totR)}">${g.totR >= 0 ? '+' : ''}${g.totR.toFixed(1)}R</span>`]; }), ['', 'Trades', 'Win', 'PF', 'Total R'])}
    <p class="muted">If both halves make money, the edge is less likely to be a fluke of one period.</p></div>
  <div class="panel"><b>Monte Carlo</b> <span class="muted">(${S.n} trades drawn at random from the real results, 5,000 times)</span>
    ${table([['Bad case (5%)', usd(mc.p5)], ['Typical (median)', usd(mc.p50)], ['Good case (95%)', usd(mc.p95)], ['Drawdown to expect (95%)', `−${mc.dd95.toFixed(1)}%`], ['Chance of ending below $5,000', `${mc.lossChance.toFixed(1)}%`]], ['', 'Final balance'])}
    <p class="muted">Which trades you happen to get is partly luck; this shows the range the same edge could have produced.</p></div>
</div>

<h2>Breakdowns</h2>
<div class="two">
  <div class="panel"><b>By month</b>${table(groupRows(groupBy(main.trades, (t) => monthKey(t.entryT))), gHead)}</div>
  <div class="panel"><b>By kill zone</b>${table(groupRows(groupBy(main.trades, (t) => t.kz === 'NY' ? 'New York 07–10' : 'London 02–05')), gHead)}
    <b>By side</b>${table(groupRows(groupBy(main.trades, (t) => (t.side === 'buy' ? 'Long' : 'Short'))), gHead)}</div>
  <div class="panel"><b>By level swept</b>${table(groupRows(groupBy(main.trades, (t) => t.level.split('+')[0])), gHead)}</div>
  <div class="panel"><b>By exit</b>${table(groupRows(groupBy(main.trades, (t) => t.reason)), gHead)}</div>
</div>

<h2>Every strategy tested (same money rules, $5,000 start, 1% risk, 2R target)</h2>
<div class="panel">${table(variants.map(([k, v, h1, h2]) => [esc(k), v.n, `${v.winRate.toFixed(0)}%`, f2(v.pf),
  `<span class="${cls(h1.totR)}">${h1.totR >= 0 ? '+' : ''}${h1.totR.toFixed(1)}R</span>`, `<span class="${cls(h2.totR)}">${h2.totR >= 0 ? '+' : ''}${h2.totR.toFixed(1)}R</span>`,
  `<span class="${cls(v.totR)}">${v.totR >= 0 ? '+' : ''}${v.totR.toFixed(1)}R</span>`, `<span class="${cls(v.net)}">${usd(v.end)}</span>`, `−${v.maxDdPct.toFixed(1)}%`])
  .concat([[`<i>Random entries (simulator check)</i>`, RS.n, `${RS.winRate.toFixed(0)}%`, f2(RS.pf), '', '', `${RS.avgR >= 0 ? '+' : ''}${RS.avgR.toFixed(3)}R / trade`, '', '']]),
  ['Strategy', 'Trades', 'Win', 'PF', 'Jul–Sep', 'Oct–Dec', 'Total R', 'Final balance', 'Max DD'])}
<p class="muted">Rules for every row were fixed before testing, and the rows were compared on Jul–Sep first. A real edge should make money in <b>both</b> halves. Random entries win about 33% at 2R and lose a little to the spread: a strategy has to clearly beat that.</p>
<p><b>C</b> fades a sweep of the Asia range in London (or the London range in New York) when a 5m candle closes back inside; stop beyond the move's extreme. <b>D</b> trades the first 5m close beyond the 08:00–08:30 New York range, stop at the other side. <b>+ 4H trend</b> takes only trades in the direction of the 4H structure (the trend box).</p></div>

<h2>Can it win 70% of trades?</h2>
<div class="panel">
<p>Win rate depends mostly on the target. A smaller target is reached more often, but each win pays less, so you need a higher win rate just to break even: <b>break-even win rate = 1 ÷ (1 + reward)</b>. At 1:0.5 that is 66.7%, at 1:1 it is 50%, at 1:2 it is 33.3%.</p>
${table(WR_ROWS.map(([k, rr, st, h1, h2, isRnd]) => [esc(k), `1 : ${rr}`, `${(100 / (1 + rr)).toFixed(1)}%`,
  isRnd ? '' : `${h1.winRate.toFixed(0)}%`, isRnd ? '' : `${h2.winRate.toFixed(0)}%`, `<b>${st.winRate.toFixed(1)}%</b>`,
  `<span class="${cls(st.avgR)}">${st.avgR >= 0 ? '+' : ''}${st.avgR.toFixed(3)}R</span>`, isRnd ? '' : `<span class="${cls(st.net)}">${usd(st.end)}</span>`]),
  ['Entries', 'Risk : reward', 'Break-even win rate', 'Win Jul–Sep', 'Win Oct–Dec', 'Win (all)', 'Avg per trade', 'Final balance'])}
<p class="muted">The NY opening-range breakout with a 0.5R target won exactly 70% in Jul–Sep, but it was picked from 32 combinations tested on that period. On Oct–Dec, data it had not seen, it won 56% and lost money. Over all 5 months it is no better than random entries with the same target (about 63% wins). A 70% win rate is easy to get with a small target; a 70% win rate that also <b>makes money</b> did not show up in any of these rules.</p>
</div>

<h2>The rules</h2>
<div class="panel"><ol>
  <li><b>Levels</b> (New York time, day starts 17:00): previous day high/low, Asia range (20:00–24:00), London range (02:00–05:00). A level only counts if price has not already traded through it that day.</li>
  <li><b>Kill zones</b>: London 02:00–05:00 (PDH/PDL, Asia H/L) and New York 07:00–10:00 (also London H/L).</li>
  <li><b>Sweep</b>: a 5m candle trades beyond one of those levels.</li>
  <li><b>CHoCH</b>: within 1 hour of the sweep's extreme, a 5m candle <b>closes</b> beyond the last swing high (after a low is swept) or swing low (after a high is swept).</li>
  <li><b>Entry</b>: limit order at the 50% of the newest fair value gap (≥ 1 point) in that move.</li>
  <li><b>Stop</b>: 1 point beyond the sweep's extreme. <b>Target</b>: ${RULES.rr}R. Stops must be 2–20 points.</li>
  <li><b>Cancel</b> if not filled in 60 minutes, if price hits the target or the stop first. One order per kill zone, one trade at a time, close anything still open at 16:50 New York.</li>
  <li><b>Money</b>: 1% of the current balance at risk, lots rounded down to 0.01, $100 per point per lot, 0.3-point spread.</li>
</ol></div>

<h2>What this does not show</h2>
<div class="panel note"><ul>
  <li>About 5 months of data is a small sample (${S.n} trades). Edges in gold change with the market; ${S.n < 100 ? 'under 100 trades the numbers can move a lot.' : 'more data would make it more reliable.'}</li>
  <li>Fills are simulated from 1-minute bid data with a fixed 0.3 spread: real spreads widen at news and the 17:00 rollover, and limit orders at an exact price do not always fill. No commission or swap is included.</li>
  <li>Gold went from ${goldMove.from.toFixed(0)} to ${goldMove.to.toFixed(0)} in this period. A strategy can look good in one kind of market and fail in another.</li>
  <li>Past results do not predict future results. This is a backtest for learning, not financial advice or a signal service.</li>
</ul></div>

<h2>All trades</h2>
<div class="panel scroll">${table(main.trades.slice().reverse().map((t) => [iso(t.entryT), t.kz, esc(t.level), `<span class="${t.side === 'buy' ? 'up' : 'down'}">${t.side === 'buy' ? 'Long' : 'Short'}</span>`, t.entry.toFixed(2), t.stop.toFixed(2), t.target.toFixed(2), t.lots.toFixed(2), esc(t.reason), `<span class="${cls(t.r)}">${t.r >= 0 ? '+' : ''}${t.r}R</span>`, `<span class="${cls(t.pnl)}">${usd(t.pnl, true)}</span>`, usd(t.balance)]),
  ['Entry (UTC)', 'Zone', 'Swept', 'Side', 'Entry', 'Stop', 'Target', 'Lots', 'Exit', 'R', 'P&L', 'Balance'])}</div>
<p class="muted">Generated by strategy/backtest.mjs · every trade is also in strategy/trades.csv.</p>
</main></body></html>`;
fs.writeFileSync(path.join(OUT, 'report.html'), html);
console.log(`\nWrote ${path.relative(ROOT, path.join(OUT, 'report.html'))} and strategy/trades.csv`);
