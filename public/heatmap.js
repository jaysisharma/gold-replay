// Session heat map: how much XAUUSD usually moves in each hour of each weekday,
// worked out from the downloaded 1-minute history (and, optionally, your trades).
(() => {
  const $ = (s) => document.querySelector(s);
  const A = window.GRAccounts;
  const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const SESSIONS = [['Asia', 20, 24], ['London', 2, 5], ['NY', 7, 10]]; // New York hours, as on the review page
  const MIN_SAMPLES = 5;  // a weekday-hour slot needs this many hours to lead the cards or set the colours
  const MIN_MINUTES = 30; // an hour needs this many 1-minute candles to count (skips scraps around opens and breaks)

  // Sequential (one hue, dark -> light on the dark surface) and diverging (red <- gray -> blue).
  const SEQ = ['#0e3d7e', '#0f4a96', '#1757ac', '#1b64be', '#2370cd', '#257de0', '#338ced', '#519ced', '#6aabf1', '#84b9f3', '#9dc8f7', '#b6d5f8', '#cce3fd'];
  const NEG = ['#383838', '#6b3637', '#9c4142', '#c95253', '#eb6263', '#f39a9a'];
  const POS = ['#383838', '#1d4778', '#1b64be', '#338ced', '#84b9f3', '#b6d5f8'];

  let m1 = [], trades = [], accounts = null, settings = {};

  const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const usd = (v, sign) => (sign && v > 0 ? '+' : v < 0 ? '−' : '') + '$' + Math.abs(v).toFixed(2);
  const usd0 = (v, sign) => (sign && v > 0 ? '+' : v < 0 ? '−' : '') + '$' + Math.round(Math.abs(v)).toLocaleString('en-US');
  const pad = (n) => String(n).padStart(2, '0');
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const fmtDate = (ms, zone) => new Intl.DateTimeFormat('en-GB', { timeZone: zone, day: '2-digit', month: 'short', year: 'numeric' }).format(new Date(ms));

  function tzOffset(ms, zone) {
    const f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - ms;
  }
  function offsetFn(zone) {
    const cache = new Map();
    return (t) => {
      const k = Math.floor(t / HOUR);
      if (!cache.has(k)) cache.set(k, tzOffset(k * HOUR, zone));
      return cache.get(k);
    };
  }

  // ---------- Colour ----------
  const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  function mix(ramp, t) {
    t = Math.max(0, Math.min(1, t));
    const x = t * (ramp.length - 1), i = Math.min(ramp.length - 2, Math.floor(x)), f = x - i;
    const a = hex(ramp[i]), b = hex(ramp[i + 1]);
    return `rgb(${a.map((v, k) => Math.round(v + (b[k] - v) * f)).join(',')})`;
  }
  function ink(rgb) {
    const [r, g, b] = rgb.match(/\d+/g).map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.3 ? '#131722' : '#ffffff';
  }

  // ---------- Data ----------
  async function load() {
    const [idx, state] = await Promise.all([
      fetch('/data/index.json', { cache: 'no-store' }).then((r) => r.json()),
      fetch('/api/state', { cache: 'no-store' }).then((r) => r.json()),
    ]);
    const parts = await Promise.all((idx.months || []).map((m) => fetch(`/data/m1/${m}.json`).then((r) => r.json())));
    m1 = [].concat(...parts).sort((a, b) => a[0] - b[0]);
    trades = state.trades || [];
    settings = state.settings || {};
    accounts = A.ensure(state.accounts, settings.balStart).accounts;
  }

  const median = (arr) => {
    if (!arr.length) return NaN;
    const s = [...arr].sort((a, b) => a - b), m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };
  const mean = (arr) => (arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : NaN);

  // Every clock hour in the chosen zone becomes one sample: its high, low, open, close, volume.
  function hourSamples(zone, from) {
    const off = offsetFn(zone);
    const out = [];
    let cur = null;
    for (const r of m1) {
      if (r[0] < from) continue;
      const local = r[0] + off(r[0]);
      const k = Math.floor(local / HOUR);
      if (!cur || cur.k !== k) {
        if (cur && cur.n >= MIN_MINUTES) out.push(cur);
        cur = { k, t: r[0], o: r[1], h: r[2], l: r[3], c: r[4], v: r[5] || 0, n: 1 };
      } else {
        if (r[2] > cur.h) cur.h = r[2];
        if (r[3] < cur.l) cur.l = r[3];
        cur.c = r[4]; cur.v += r[5] || 0; cur.n++;
      }
    }
    if (cur && cur.n >= MIN_MINUTES) out.push(cur);
    for (const s of out) {
      const d = new Date(s.k * HOUR);
      s.wd = d.getUTCDay();
      s.hr = d.getUTCHours();
    }
    return out;
  }

  // "NFP ×5, CPI ×2": the high-impact releases that fell in these hours.
  function countNews(list) {
    const c = new Map();
    for (const s of list) for (const name of new Set((s.news || []).map(GRNews.short))) c.set(name, (c.get(name) || 0) + 1);
    return [...c.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ×${v}`).join(', ');
  }
  function statsOf(list) {
    if (!list.length) return null;
    const ranges = list.map((s) => s.h - s.l), moves = list.map((s) => Math.abs(s.c - s.o));
    return {
      n: list.length,
      range: median(ranges), rangeAvg: mean(ranges), rangeMax: Math.max(...ranges),
      move: median(moves), moveAvg: mean(moves),
      up: (list.filter((s) => s.c > s.o).length / list.length) * 100,
      volAvg: mean(list.map((s) => s.v)),
      mins: mean(list.map((s) => s.n)), // traded minutes per hour (under 60 around the daily break)
      newsHours: list.filter((s) => s.news && s.news.length).length,
      news: countNews(list),
    };
  }
  function tradeStats(list) {
    if (!list.length) return null;
    const pnl = list.reduce((s, t) => s + t.pnlUsd, 0);
    return { n: list.length, pnl, wins: list.filter((t) => t.pnlUsd > 0).length };
  }

  // Which session (New York hours) the middle of a column falls in.
  function sessionFor(hr, zone, ref) {
    const ny = ((hr + 0.5) * HOUR - tzOffset(ref, zone) + tzOffset(ref, 'America/New_York')) / HOUR;
    const h = ((ny % 24) + 24) % 24;
    const s = SESSIONS.find(([, a, b]) => h >= a && h < b);
    return s ? s[0] : '';
  }

  // ---------- Render ----------
  let cells = {}; // key "wd-hr" -> info for the tooltip
  function render() {
    const measure = $('#fMeasure').value;
    const months = Number($('#fPeriod').value);
    const zone = $('#fTz').value;
    const isPnl = measure === 'pnl';
    $('#acctWrap').classList.toggle('hidden', !isPnl);
    $('#hm').classList.toggle('novalues', !$('#fValues').checked);
    if (!m1.length) { $('#status').textContent = 'No data yet: run "npm run fetch".'; return; }

    const lastT = m1[m1.length - 1][0];
    const from = months ? lastT - months * 30 * DAY : 0;
    const off = offsetFn(zone);
    // Mark each hour with the high-impact USD news released in it (scheduled times, see news.js).
    const hiNews = window.GRNews ? GRNews.filter(GRNews.all(), { minImpact: 'High', cur: 'USD' }) : [];
    const newsMode = $('#fNews').value;
    let samples = hourSamples(zone, from);
    for (const smp of samples) {
      const start = smp.k * HOUR - off(smp.t); // UTC start of this local hour
      smp.news = GRNews.between(hiNews, start, start + HOUR);
      smp.after = GRNews.between(hiNews, start - HOUR, start).length > 0; // the hour after a release
    }
    if (newsMode === 'without') samples = samples.filter((x) => !x.news.length && !x.after);
    else if (newsMode === 'only') samples = samples.filter((x) => x.news.length);
    $('#newsWrap').classList.toggle('hidden', isPnl);

    // Group by weekday x hour.
    const grid = {}, byHour = Array.from({ length: 24 }, () => []), byDay = Array.from({ length: 7 }, () => []);
    if (isPnl) {
      const acctId = $('#fAcct').value;
      const list = trades.filter((t) => A.isClosed(t) && t.pnlUsd != null && t.entryTime >= from && (!acctId || A.acctOf(t) === acctId));
      for (const t of list) {
        const d = new Date(t.entryTime + off(t.entryTime));
        const wd = d.getUTCDay(), hr = d.getUTCHours();
        (grid[`${wd}-${hr}`] ||= []).push(t);
        byHour[hr].push(t);
        byDay[wd].push(t);
      }
    } else {
      for (const s of samples) {
        (grid[`${s.wd}-${s.hr}`] ||= []).push(s);
        byHour[s.hr].push(s);
        byDay[s.wd].push(s);
      }
    }
    const agg = isPnl ? tradeStats : statsOf;
    cells = {};
    for (const k of Object.keys(grid)) cells[k] = agg(grid[k]);
    const hourStats = byHour.map(agg), dayStats = byDay.map(agg);

    // Value shown and coloured for each measure.
    const maxVol = Math.max(0, ...Object.values(cells).map((c) => (c && c.volAvg) || 0));
    const val = (c) => {
      if (!c) return NaN;
      if (measure === 'range') return c.range;
      if (measure === 'move') return c.move;
      if (measure === 'up') return c.up;
      if (measure === 'vol') return maxVol ? (c.volAvg / maxVol) * 100 : NaN;
      return c.pnl;
    };
    const label = (v) => {
      if (!Number.isFinite(v)) return '';
      if (measure === 'range' || measure === 'move') return v.toFixed(v >= 10 ? 0 : 1);
      if (measure === 'pnl') return usd0(v, true);
      return Math.round(v) + '%';
    };
    // Slots seen only a few times (e.g. the edge of the weekend) don't set the colour scale.
    const solid = (c) => c && (isPnl || c.n >= MIN_SAMPLES);
    let vals = Object.values(cells).filter(solid).map(val).filter(Number.isFinite);
    if (!vals.length) vals = Object.values(cells).map(val).filter(Number.isFinite);
    const lo = Math.min(...vals), hi = Math.max(...vals);
    const diverging = measure === 'up' || measure === 'pnl';
    const center = measure === 'up' ? 50 : 0;
    const span = diverging ? Math.max(1e-9, ...vals.map((v) => Math.abs(v - center))) : 0;
    const color = (v) => {
      if (diverging) return v >= center ? mix(POS, (v - center) / span) : mix(NEG, (center - v) / span);
      return mix(SEQ, hi > lo ? (v - lo) / (hi - lo) : 0.5);
    };

    // Rows: only weekdays that have data (in some zones gold's week reaches into Saturday).
    const rows = [0, 1, 2, 3, 4, 5, 6].filter((wd) => Object.keys(cells).some((k) => k.startsWith(`${wd}-`)));
    const zoneName = $('#fTz').selectedOptions[0].textContent;
    let html = '<div></div>';
    for (let h = 0; h < 24;) {
      const s = sessionFor(h, zone, lastT);
      let e = h + 1;
      while (e < 24 && sessionFor(e, zone, lastT) === s) e++;
      html += `<div class="sess ${s ? '' : 'none'}" style="grid-column: span ${e - h}">${s ? `${s} session` : ''}</div>`;
      h = e;
    }
    html += '<div></div>';
    for (let h = 0; h < 24; h++) html += `<div class="colh" role="columnheader">${pad(h)}</div>`;
    for (const wd of rows) {
      html += `<div class="rowh" role="rowheader">${DAYS[wd]}</div>`;
      for (let h = 0; h < 24; h++) {
        const c = cells[`${wd}-${h}`];
        const v = val(c);
        if (!Number.isFinite(v)) { html += `<div class="cell empty" data-k="${wd}-${h}" role="cell"></div>`; continue; }
        const bg = color(v);
        html += `<div class="cell" data-k="${wd}-${h}" role="cell" style="background:${bg};color:${ink(bg)}"><span>${esc(label(v))}</span></div>`;
      }
    }
    $('#hm').innerHTML = rows.length ? html : `<p class="muted">${isPnl ? 'No closed trades in this period.' : 'No data in this period.'}</p>`;

    // Title, note, legend.
    const titles = {
      range: 'Typical range per hour ($ high − low, median)',
      move: 'Typical move per hour ($ open → close, median)',
      up: 'Hours that closed higher (%)',
      vol: 'Activity: average tick volume (% of the busiest hour)',
      pnl: 'Your closed trades: total P&L by entry hour',
    };
    $('#hmTitle').textContent = titles[measure];
    const first = isPnl ? from : (samples[0] ? samples[0].t : from);
    $('#hmNote').textContent = isPnl
      ? `${Object.values(cells).reduce((s, c) => s + c.n, 0)} trades · hours in ${zoneName}`
      : `${samples.length.toLocaleString('en-US')} hours from ${fmtDate(first, zone)} to ${fmtDate(lastT, zone)} · hours in ${zoneName}`;
    const legendRamp = diverging ? [...NEG].reverse().concat(POS.slice(1)) : SEQ;
    const ends = diverging
      ? (measure === 'up' ? [`${Math.round(center - span)}% (more down hours)`, `${Math.round(center + span)}% (more up hours)`] : [usd0(-span, true), usd0(span, true)])
      : [label(lo), label(hi)].map((x) => (measure === 'range' || measure === 'move' ? '$' + x : x));
    $('#legend').innerHTML = `<span>${esc(ends[0])}</span><span class="ramp" style="background:linear-gradient(90deg,${legendRamp.join(',')})"></span><span>${esc(ends[1])}</span>${diverging ? `<span>· gray = ${measure === 'up' ? '50%' : '$0'}</span>` : '<span>· darker = quieter, lighter = busier</span>'}`;

    renderBars('#byHour', hourStats, (i) => pad(i), (i) => `${pad(i)}:00–${pad((i + 1) % 24)}:00`, val, label, measure);
    renderBars('#byDay', dayStats, (i) => DAYS[i], (i) => DAY_NAMES[i], val, label, measure, rows);
    renderCards(measure, hourStats, dayStats, val, label, rows);
    $('#status').textContent = 'Up to date';
  }

  function renderBars(sel, stats, short, long, val, label, measure, only) {
    const idx = (only || stats.map((_, i) => i)).filter((i) => stats[i]);
    const vs = idx.map((i) => val(stats[i]));
    const signed = measure === 'pnl' || measure === 'up';
    const base = measure === 'up' ? 50 : 0;
    const max = Math.max(1e-9, ...vs.map((v) => Math.abs(v - base)));
    $(sel).innerHTML = (only || stats.map((_, i) => i)).map((i) => {
      const s = stats[i];
      const v = s ? val(s) : NaN;
      const hgt = Number.isFinite(v) ? Math.max(1, (Math.abs(v - base) / max) * 100) : 0;
      const neg = signed && v < base;
      const tip = s ? `${long(i)}: ${label(v)}${s.n ? ` (${plural(s.n, measure === 'pnl' ? 'trade' : 'hour')})` : ''}` : `${long(i)}: no data`;
      return `<div class="b" title="${esc(tip)}"><i class="${neg ? 'neg' : ''}" style="height:${hgt}%"></i><small>${esc(short(i))}</small></div>`;
    }).join('');
  }

  function renderCards(measure, hourStats, dayStats, val, label, rows) {
    const best = (arr, idxs, dir) => {
      let bi = -1, bv = dir > 0 ? -Infinity : Infinity;
      for (const i of idxs) {
        const s = arr[i];
        if (!s) continue;
        const v = val(s);
        if (Number.isFinite(v) && (dir > 0 ? v > bv : v < bv)) { bi = i; bv = v; }
      }
      return bi;
    };
    const hrs = [...Array(24).keys()];
    // Quietest hour among hours the market is usually open (enough samples).
    const maxN = Math.max(0, ...hourStats.map((s) => (s ? s.n : 0)));
    const openHrs = hrs.filter((i) => hourStats[i] && hourStats[i].n >= maxN * 0.5);
    const fmt = (v) => (measure === 'range' || measure === 'move' ? '$' + label(v) : label(v));
    const cellList = Object.entries(cells).filter(([, c]) => c);
    const solidList = measure === 'pnl' ? cellList : cellList.filter(([, c]) => c.n >= MIN_SAMPLES);
    const topCell = solidList.reduce((b, e) => (val(e[1]) > (b ? val(b[1]) : -Infinity) ? e : b), null);
    const card = (k, v, sub) => `<div class="card"><span>${esc(k)}</span><b>${esc(v)}</b>${sub ? `<span>${esc(sub)}</span>` : ''}</div>`;
    const hName = (i) => `${String(i).padStart(2, '0')}:00–${String((i + 1) % 24).padStart(2, '0')}:00`;
    let html = '';
    if (measure === 'pnl') {
      const total = cellList.reduce((s, [, c]) => s + c.pnl, 0), n = cellList.reduce((s, [, c]) => s + c.n, 0);
      const bh = best(hourStats, hrs, 1), wh = best(hourStats, hrs, -1);
      html += card('Trades', n, usd(total, true) + ' total');
      if (bh >= 0) html += card('Best entry hour', hName(bh), `${usd(hourStats[bh].pnl, true)} · ${plural(hourStats[bh].n, 'trade')}`);
      if (wh >= 0) html += card('Worst entry hour', hName(wh), `${usd(hourStats[wh].pnl, true)} · ${plural(hourStats[wh].n, 'trade')}`);
      const bd = best(dayStats, rows, 1);
      if (bd >= 0) html += card('Best weekday', DAY_NAMES[bd], usd(dayStats[bd].pnl, true));
    } else {
      const bh = best(hourStats, openHrs, 1), qh = best(hourStats, openHrs, -1), bd = best(dayStats, rows, 1);
      if (bh >= 0) html += card(measure === 'up' ? 'Most often up' : 'Busiest hour', hName(bh), fmt(val(hourStats[bh])));
      if (qh >= 0) html += card(measure === 'up' ? 'Most often down' : 'Quietest open hour', hName(qh), fmt(val(hourStats[qh])));
      if (bd >= 0) html += card(measure === 'up' ? 'Most often up day' : 'Busiest weekday', DAY_NAMES[bd], fmt(val(dayStats[bd])));
      if (topCell) {
        const [wd, hr] = topCell[0].split('-').map(Number);
        html += card(measure === 'up' ? 'Strongest up lean' : 'Busiest single slot', `${DAYS[wd]} ${hName(hr)}`, fmt(val(topCell[1])));
      }
    }
    $('#cards').innerHTML = html;
  }

  // ---------- Tooltip ----------
  function tipFor(k) {
    const c = cells[k];
    const [wd, hr] = k.split('-').map(Number);
    const zone = $('#fTz').value;
    const head = `<b>${DAY_NAMES[wd]} · ${pad(hr)}:00–${pad((hr + 1) % 24)}:00</b>`;
    const sess = sessionFor(hr, zone, m1.length ? m1[m1.length - 1][0] : Date.now());
    const sessLine = sess ? `<div class="muted">${sess} session</div>` : '';
    if (!c) return `${head}<div class="muted">No data for this hour.</div>`;
    if ($('#fMeasure').value === 'pnl') {
      return `${head}${sessLine}<div>${usd(c.pnl, true)} from ${c.n} trade${c.n === 1 ? '' : 's'}</div><div>${c.wins} win${c.wins === 1 ? '' : 's'} · ${Math.round((c.wins / c.n) * 100)}% win rate</div>`;
    }
    return `${head}${sessLine}
      <div>Typical range ${usd(c.range)} · average ${usd(c.rangeAvg)} · biggest ${usd(c.rangeMax)}</div>
      <div>Typical move ${usd(c.move)} · average ${usd(c.moveAvg)}</div>
      <div>Closed higher in ${Math.round(c.up)}% of ${plural(c.n, 'hour')}${c.n < MIN_SAMPLES ? ' (too few to rely on)' : ''}</div>
      ${c.news ? `<div>High-impact news in ${c.newsHours} of these ${plural(c.n, 'hour')}: ${esc(c.news)}</div>` : ''}${c.mins < 55 ? `<div class="muted">Only about ${Math.round(c.mins)} minutes trade in this hour (daily break or week open), so its range is smaller.</div>` : ''}`;
  }
  $('#hm').addEventListener('mousemove', (e) => {
    const el = e.target.closest('.cell');
    const tip = $('#tip');
    if (!el) return tip.classList.add('hidden');
    tip.innerHTML = tipFor(el.dataset.k);
    tip.classList.remove('hidden');
    const w = tip.offsetWidth, h = tip.offsetHeight;
    let x = e.clientX + 14, y = e.clientY + 14;
    if (x + w > innerWidth - 8) x = e.clientX - w - 14;
    if (y + h > innerHeight - 8) y = e.clientY - h - 14;
    tip.style.left = `${x}px`; tip.style.top = `${y}px`;
  });
  $('#hm').addEventListener('mouseleave', () => $('#tip').classList.add('hidden'));

  // ---------- Start ----------
  async function init() {
    try {
      await Promise.all([load(), GRNews.load()]);
    } catch {
      $('#status').textContent = 'Could not load data: is the server running (npm start)?';
      return;
    }
    const zone = settings.tz || 'Asia/Kathmandu';
    if (![...$('#fTz').options].some((o) => o.value === zone)) $('#fTz').insertAdjacentHTML('afterbegin', `<option value="${esc(zone)}">${esc(zone)}</option>`);
    $('#fTz').value = zone;
    $('#fAcct').insertAdjacentHTML('beforeend', accounts.list.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join(''));
    for (const id of ['#fMeasure', '#fPeriod', '#fTz', '#fAcct', '#fValues', '#fNews']) $(id).addEventListener('change', render);
    render();
  }
  init();
})();
