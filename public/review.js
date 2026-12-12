/* Gold Replay · trade review: every backtest trade from the local database, with filters,
   stats, equity curve, breakdowns, and editable tags and notes. */
(() => {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;
  const BUILT_IN_TAGS = ['Asia H/L', 'London H/L', 'PDH/PDL', 'PWH/PWL', 'EQH/EQL', 'Swing H/L',
    'OB', 'FVG entry', 'BOS/CHoCH', 'HTF bias', 'Failed breakout', 'A+', 'A', 'B'];
  const SESSIONS = [['Asia', 20, 24], ['London', 2, 5], ['NY', 7, 10]];
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const sgn = (v, d = 2) => (v == null || isNaN(v) ? '—' : (v >= 0 ? '+' : '') + v.toFixed(d));

  const GA = window.GRAccounts;
  let trades = [], settings = {}, rev = 0, accounts = null;
  const filterTags = new Set();

  // ---------- Time helpers (New York sessions, user's chart time zone for display) ----------
  const nyFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', weekday: 'short', hour: '2-digit' });
  function nyParts(ms) {
    const p = Object.fromEntries(nyFmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    return { hour: +p.hour, weekday: p.weekday };
  }
  function sessionOf(ms) {
    const { hour } = nyParts(ms);
    for (const [name, h0, h1] of SESSIONS) if (hour >= h0 && hour < h1) return `${name} session`;
    return 'Off-session';
  }
  const fmtTime = (ms) => new Intl.DateTimeFormat('en-GB', {
    timeZone: settings.tz || 'UTC', day: '2-digit', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date(ms));
  const dayKey = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: settings.tz || 'UTC' }).format(new Date(ms)); // YYYY-MM-DD

  let toastTimer = null;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
  }

  // ---------- Data ----------
  // High-impact USD news around a trade: released while it was open, or in the 30 minutes before entry.
  const NEWS_BEFORE = 30 * 60000;
  function newsFor(t) {
    const hi = GRNews.filter(GRNews.all(), { minImpact: 'High', cur: 'USD' });
    const end = t.exitTime || t.entryTime;
    const during = GRNews.between(hi, t.entryTime, end + 1);
    const before = GRNews.between(hi, t.entryTime - NEWS_BEFORE, t.entryTime);
    return { during, before, kind: during.length ? 'During the trade' : before.length ? 'Up to 30 min before entry' : 'No high-impact news' };
  }
  const newsCell = (n) => {
    const items = [...n.before.map((e) => ({ e, w: 'before' })), ...n.during.map((e) => ({ e, w: 'during' }))];
    if (!items.length) return '<span class="muted">—</span>';
    const names = [...new Map(items.map((x) => [GRNews.short(x.e) + x.w, x])).values()];
    return names.map(({ e, w }) => `<span class="newschip ${w}" title="${esc(fmtTime(e.t))} · ${esc(e.title)}${w === 'before' ? ' (before entry)' : ' (while open)'}">${esc(GRNews.short(e))}</span>`).join(' ');
  };

  async function load() {
    await GRNews.load();
    const s = await (await fetch('/api/state', { cache: 'no-store' })).json();
    settings = s.settings || {};
    rev = s.rev;
    accounts = GA.ensure(s.accounts, settings.balStart).accounts;
    // Closed trades only (pending / cancelled terminal orders are not trades). A terminal
    // trade placed without a stop loss has no R: it counts as 0R in the R stats.
    trades = (s.trades || []).filter(GA.isClosed).map((t) => ({ ...t, r: t.r ?? 0, session: t.session || sessionOf(t.entryTime) }));
    for (const t of trades) t.news = newsFor(t);
    const sel = $('#fAcct');
    const keep = sel.value || (sel.dataset.init ? '' : accounts.active);
    sel.dataset.init = '1';
    sel.innerHTML = '<option value="">All accounts</option>' + accounts.list.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('');
    sel.value = accounts.list.some((a) => a.id === keep) ? keep : '';
    $('#status').textContent = `${trades.length} closed trade${trades.length === 1 ? '' : 's'} in the database`;
    buildFilterOptions();
    render();
  }
  async function patchTrade(id, patch) {
    const r = await fetch(`/api/trades/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) });
    if (!r.ok) throw new Error('Save failed');
    const out = await r.json();
    rev = out.rev;
    const i = trades.findIndex((t) => t.id === out.trade.id);
    if (i >= 0) trades[i] = { ...out.trade, session: out.trade.session || sessionOf(out.trade.entryTime) };
    $('#status').textContent = 'Saved';
  }

  // ---------- Filters ----------
  const allTagsOf = (t) => [...(t.tags || []), t.session];
  function knownTags() {
    const set = new Set([...BUILT_IN_TAGS, ...(settings.customTags || [])]);
    for (const t of trades) for (const g of t.tags || []) set.add(g);
    return [...set];
  }
  function buildFilterOptions() {
    const tfs = [...new Set(trades.map((t) => t.tf).filter(Boolean))];
    $('#fTf').innerHTML = '<option value="">All</option>' + tfs.map((x) => `<option>${esc(x)}</option>`).join('');
    const used = new Set(trades.flatMap((t) => t.tags || []));
    $('#fTags').innerHTML = [...used].sort().map((g) => `<button class="chip${filterTags.has(g) ? ' on' : ''}" data-ftag="${esc(g)}">${esc(g)}</button>`).join('')
      || '<span class="muted">No tagged trades yet</span>';
  }
  function filtered() {
    const from = $('#fFrom').value, to = $('#fTo').value;
    const side = $('#fSide').value, sess = $('#fSession').value, res = $('#fResult').value, tf = $('#fTf').value;
    const acct = $('#fAcct').value;
    return trades.filter((t) => {
      if (acct && GA.acctOf(t) !== acct) return false;
      const d = dayKey(t.entryTime);
      if (from && d < from) return false;
      if (to && d > to) return false;
      if (side && t.side !== side) return false;
      if (sess && t.session !== sess) return false;
      if (tf && t.tf !== tf) return false;
      if (res === 'win' && !(t.pts > 0)) return false;
      if (res === 'loss' && !(t.pts <= 0)) return false;
      const nf = $('#fNews').value;
      if (nf === 'near' && t.news.kind === 'No high-impact news') return false;
      if (nf === 'none' && t.news.kind !== 'No high-impact news') return false;
      for (const g of filterTags) if (!(t.tags || []).includes(g)) return false;
      return true;
    }).sort((a, b) => a.entryTime - b.entryTime);
  }

  // ---------- Stats ----------
  function stats(list) {
    const n = list.length;
    const wins = list.filter((t) => t.pts > 0), losses = list.filter((t) => t.pts <= 0);
    const totR = list.reduce((a, t) => a + t.r, 0);
    const grossW = wins.reduce((a, t) => a + t.r, 0), grossL = -losses.reduce((a, t) => a + t.r, 0);
    let eq = 0, peak = 0, dd = 0, streakW = 0, streakL = 0, curW = 0, curL = 0;
    for (const t of list) {
      eq += t.r; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq);
      if (t.pts > 0) { curW++; curL = 0; } else { curL++; curW = 0; }
      streakW = Math.max(streakW, curW); streakL = Math.max(streakL, curL);
    }
    const totUsd = list.reduce((a, t) => a + (t.pnlUsd || 0), 0);
    const avg = (arr, f) => (arr.length ? arr.reduce((a, t) => a + f(t), 0) / arr.length : null);
    return {
      n, totR, totUsd, win: n ? (wins.length / n) * 100 : null,
      avgR: n ? totR / n : null,
      avgWin: avg(wins, (t) => t.r), avgLoss: avg(losses, (t) => t.r),
      pf: grossL ? grossW / grossL : n && grossW ? Infinity : null,
      dd, streakW, streakL,
      mfeR: avg(list.filter((t) => t.mfe != null && t.slPts), (t) => t.mfe / t.slPts),
      maeR: avg(list.filter((t) => t.mae != null && t.slPts), (t) => t.mae / t.slPts),
      dur: avg(list.filter((t) => t.durationMin != null), (t) => t.durationMin),
    };
  }

  const usd = (v, sign = false) => (sign && v >= 0 ? '+' : v < 0 ? '−' : '') + '$' + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  // Balance of the account picked in the filter (or the active account).
  const balAcct = () => accounts.list.find((a) => a.id === $('#fAcct').value) || GA.active(accounts);
  const balAll = () => GA.balanceOf(balAcct(), trades);
  function renderCards(list) {
    const s = stats(list);
    const card = (label, val, cls = '') => `<div class="card"><span>${label}</span><b class="${cls}">${val}</b></div>`;
    const cls = (v) => (v == null ? '' : v >= 0 ? 'up' : 'down');
    $('#cards').innerHTML =
      card('Net P&L', usd(s.totUsd, true), cls(s.totUsd)) +
      card(`Balance · ${esc(balAcct().name)}`, usd(balAll()), cls(balAll() - balAcct().start)) +
      card('Trades', s.n) +
      card('Win rate', s.win == null ? '—' : s.win.toFixed(0) + '%') +
      card('Total R', sgn(s.totR), cls(s.totR)) +
      card('Avg R (expectancy)', sgn(s.avgR), cls(s.avgR)) +
      card('Profit factor', s.pf == null ? '—' : s.pf === Infinity ? '∞' : s.pf.toFixed(2)) +
      card('Avg win / loss', `${sgn(s.avgWin)} / ${sgn(s.avgLoss)}`) +
      card('Max drawdown', s.n ? `−${s.dd.toFixed(2)}R` : '—', s.dd ? 'down' : '') +
      card('Streaks W / L', s.n ? `${s.streakW} / ${s.streakL}` : '—') +
      card('Avg best move', s.mfeR == null ? '—' : `${s.mfeR.toFixed(2)}R`) +
      card('Avg worst move', s.maeR == null ? '—' : `${s.maeR.toFixed(2)}R`) +
      card('Avg time in trade', s.dur == null ? '—' : s.dur >= 60 ? `${(s.dur / 60).toFixed(1)}h` : `${Math.round(s.dur)}m`);
    $('#ddLabel').textContent = s.n < 30 && s.n ? `Only ${s.n} trades: treat these numbers as noise until you have 30+` : '';
  }

  function renderEquity(list) {
    const el = $('#equity');
    if (!list.length) { el.innerHTML = '<div class="empty">No trades match these filters.</div>'; return; }
    const W = el.clientWidth || 800, H = el.clientHeight || 220, P = { l: 44, r: 12, t: 10, b: 22 };
    const pts = [0];
    for (const t of list) pts.push(pts[pts.length - 1] + t.r);
    const lo = Math.min(0, ...pts), hi = Math.max(0, ...pts), span = hi - lo || 1;
    const x = (i) => P.l + (i / (pts.length - 1 || 1)) * (W - P.l - P.r);
    const y = (v) => P.t + (1 - (v - lo) / span) * (H - P.t - P.b);
    const path = pts.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
    const last = pts[pts.length - 1];
    const col = last >= 0 ? '#26a69a' : '#ef5350';
    const ticks = [lo, (lo + hi) / 2, hi].map((v) => `<text x="${P.l - 6}" y="${y(v) + 3}" text-anchor="end">${v.toFixed(1)}R</text>`).join('');
    const dots = list.map((t, i) => `<circle cx="${x(i + 1)}" cy="${y(pts[i + 1])}" r="${list.length > 80 ? 1.5 : 2.5}" fill="${t.r > 0 ? '#26a69a' : '#ef5350'}"><title>${esc(fmtTime(t.entryTime))} · ${sgn(t.r)}R</title></circle>`).join('');
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" font-size="10" fill="#787b86">
      <line x1="${P.l}" x2="${W - P.r}" y1="${y(0)}" y2="${y(0)}" stroke="#2a2e39" />
      ${ticks}
      <path d="${path}" fill="none" stroke="${col}" stroke-width="1.6" />
      ${dots}
      <text x="${W - P.r}" y="${H - 6}" text-anchor="end">${list.length} trades · ${sgn(last)}R</text>
    </svg>`;
  }

  function breakdown(el, groups, clickKind) {
    const rows = [...groups].filter(([, l]) => l.length).map(([k, l]) => [k, stats(l)]).sort((a, b) => b[1].n - a[1].n || b[1].totR - a[1].totR);
    if (!rows.length) { $(el).innerHTML = '<div class="empty">—</div>'; return; }
    $(el).innerHTML = `<table><thead><tr><th></th><th>Trades</th><th>Win</th><th>Avg R</th><th>Total R</th><th>PF</th></tr></thead><tbody>${
      rows.map(([k, s]) => `<tr class="${clickKind ? 'click' : ''}" ${clickKind ? `data-${clickKind}="${esc(k)}"` : ''}>
        <td>${esc(k)}</td><td>${s.n}</td><td>${s.win.toFixed(0)}%</td>
        <td class="${s.avgR >= 0 ? 'up' : 'down'}">${sgn(s.avgR)}</td>
        <td class="${s.totR >= 0 ? 'up' : 'down'}">${sgn(s.totR, 1)}</td>
        <td>${s.pf == null ? '—' : s.pf === Infinity ? '∞' : s.pf.toFixed(2)}</td></tr>`).join('')}</tbody></table>`;
  }
  const groupBy = (list, keyFn) => {
    const m = new Map();
    for (const t of list) for (const k of [].concat(keyFn(t))) { if (!m.has(k)) m.set(k, []); m.get(k).push(t); }
    return m;
  };

  function renderTable(list) {
    const known = knownTags();
    if (!list.length) { $('#trades').innerHTML = '<tr><td class="empty">No trades match these filters.</td></tr>'; return; }
    $('#trades').innerHTML = `<thead><tr><th>Entry</th><th>Side</th><th>TF</th><th>Session</th><th>Entry</th><th>Exit</th><th>Exit reason</th><th>News</th>
      <th>R</th><th>$</th><th>Lots</th><th>Best / worst</th><th>Tags</th><th>Note</th><th></th></tr></thead><tbody>${
      list.slice().reverse().map((t) => {
        const tags = t.tags || [];
        const add = known.filter((g) => !tags.includes(g));
        return `<tr data-id="${t.id}">
          <td>${esc(fmtTime(t.entryTime))}</td>
          <td class="${t.side === 'buy' ? 'up' : 'down'}">${t.side === 'buy' ? 'Long' : 'Short'}</td>
          <td>${esc(t.tf || '')}</td>
          <td>${esc(t.session.replace(' session', ''))}</td>
          <td>${t.entry.toFixed(2)}</td>
          <td>${t.exit.toFixed(2)}</td>
          <td>${esc(t.reason || '')}</td>
          <td>${newsCell(t.news)}</td>
          <td class="${t.r > 0 ? 'up' : 'down'}"><b>${sgn(t.r)}</b></td>
          <td class="${t.r > 0 ? 'up' : 'down'}">${t.pnlUsd != null ? usd(t.pnlUsd, true) : '—'}</td>
          <td>${t.lots != null ? t.lots.toFixed(2) : '—'}</td>
          <td>${t.mfe != null && t.slPts ? `${(t.mfe / t.slPts).toFixed(1)}R / ${(t.mae / t.slPts).toFixed(1)}R` : '—'}</td>
          <td><div class="rtags">${tags.map((g) => `<button class="chip on" data-rm="${esc(g)}" title="Remove tag">${esc(g)} ×</button>`).join('')}
            ${add.length ? `<select class="rowbtn" data-add><option value="">+ tag</option>${add.map((g) => `<option>${esc(g)}</option>`).join('')}</select>` : ''}</div></td>
          <td class="note" data-note>${esc(t.note || '')}</td>
          <td style="white-space:nowrap"><a class="rowbtn" href="/?review=${t.id}" title="Replay the chart to one hour after this trade">Chart</a>
            <button class="rowbtn del" data-del title="Delete this trade">✕</button></td>
        </tr>`;
      }).join('')}</tbody>`;
  }

  function render() {
    const list = filtered();
    renderCards(list);
    renderEquity(list);
    breakdown('#byTag', groupBy(list, (t) => t.tags || []), 'ftag');
    breakdown('#bySession', groupBy(list, (t) => t.session), 'fsession');
    const order = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    breakdown('#byDay', new Map([...groupBy(list, (t) => nyParts(t.entryTime).weekday)].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]))), null);
    breakdown('#bySide', groupBy(list, (t) => [t.side === 'buy' ? 'Long' : 'Short', t.reason || 'Other']), null);
    breakdown('#byNews', groupBy(list, (t) => t.news.kind), null);
    renderTable(list);
  }

  // ---------- Events ----------
  for (const id of ['#fAcct', '#fFrom', '#fTo', '#fSide', '#fSession', '#fResult', '#fTf', '#fNews']) $(id).addEventListener('change', render);
  $('#fTags').addEventListener('click', (e) => {
    const b = e.target.closest('[data-ftag]');
    if (!b) return;
    const g = b.dataset.ftag;
    filterTags.has(g) ? filterTags.delete(g) : filterTags.add(g);
    buildFilterOptions();
    render();
  });
  $('#byTag').addEventListener('click', (e) => {
    const r = e.target.closest('[data-ftag]');
    if (!r) return;
    filterTags.add(r.dataset.ftag);
    buildFilterOptions();
    render();
  });
  $('#bySession').addEventListener('click', (e) => {
    const r = e.target.closest('[data-fsession]');
    if (!r) return;
    $('#fSession').value = $('#fSession').value === r.dataset.fsession ? '' : r.dataset.fsession;
    render();
  });
  $('#btnReset').addEventListener('click', () => {
    for (const id of ['#fFrom', '#fTo', '#fSide', '#fSession', '#fResult', '#fTf', '#fNews']) $(id).value = '';
    filterTags.clear();
    buildFilterOptions();
    render();
  });

  $('#trades').addEventListener('click', async (e) => {
    const row = e.target.closest('tr[data-id]');
    if (!row) return;
    const id = Number(row.dataset.id);
    const t = trades.find((x) => x.id === id);
    if (!t) return;
    const rm = e.target.closest('[data-rm]');
    if (rm) {
      try { await patchTrade(id, { tags: (t.tags || []).filter((g) => g !== rm.dataset.rm) }); render(); buildFilterOptions(); } catch (err) { toast(err.message); }
      return;
    }
    if (e.target.closest('[data-del]')) {
      if (!confirm(`Delete this ${t.side === 'buy' ? 'long' : 'short'} from ${fmtTime(t.entryTime)} (${sgn(t.r)}R)? This cannot be undone.`)) return;
      const r = await fetch(`/api/trades/${id}`, { method: 'DELETE' });
      if (r.ok) { trades = trades.filter((x) => x.id !== id); render(); buildFilterOptions(); toast('Trade deleted'); }
      return;
    }
    const cell = e.target.closest('[data-note]');
    if (cell && !cell.querySelector('textarea')) {
      cell.innerHTML = `<textarea maxlength="2000">${esc(t.note || '')}</textarea>`;
      const ta = cell.querySelector('textarea');
      ta.focus();
      const done = async () => {
        const v = ta.value.trim();
        if (v !== (t.note || '')) { try { await patchTrade(id, { note: v }); } catch (err) { toast(err.message); } }
        render();
      };
      ta.addEventListener('blur', done, { once: true });
      ta.addEventListener('keydown', (k) => { if (k.key === 'Enter' && !k.shiftKey) { k.preventDefault(); ta.blur(); } if (k.key === 'Escape') { ta.value = t.note || ''; ta.blur(); } });
    }
  });
  $('#trades').addEventListener('change', async (e) => {
    const sel = e.target.closest('[data-add]');
    if (!sel || !sel.value) return;
    const id = Number(sel.closest('tr').dataset.id);
    const t = trades.find((x) => x.id === id);
    try { await patchTrade(id, { tags: [...(t.tags || []), sel.value] }); render(); buildFilterOptions(); } catch (err) { toast(err.message); }
  });

  $('#btnCsv').addEventListener('click', () => {
    const list = filtered();
    if (!list.length) return toast('No trades to export.');
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const head = 'id,side,timeframe,session,entry_time,entry,stop,target,exit_time,exit,reason,points,R,lots,risk_usd,pnl_usd,best_pts,worst_pts,minutes,news,tags,note';
    const iso = (ms) => (ms ? new Date(ms).toISOString() : '');
    const lines = list.map((t) => [t.id, t.side, t.tf, q(t.session), iso(t.entryTime), t.entry, t.sl0 ?? t.sl, t.tp ?? '', iso(t.exitTime), t.exit,
      q(t.reason), t.pts, t.r, t.lots ?? '', t.riskUsd ?? '', t.pnlUsd ?? '', t.mfe ?? '', t.mae ?? '', t.durationMin ?? '',
      q([...t.news.before, ...t.news.during].map((e) => GRNews.short(e)).join('; ')), q((t.tags || []).join('; ')), q(t.note)].join(','));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([[head, ...lines].join('\n')], { type: 'text/csv' }));
    a.download = `gold-replay-review-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  });

  // Pick up trades added in the chart window while this page is open.
  setInterval(async () => {
    if (document.activeElement?.tagName === 'TEXTAREA') return;
    try {
      const r = await (await fetch('/api/rev', { cache: 'no-store' })).json();
      if (r.rev > rev) load();
    } catch {}
  }, 5000);
  window.addEventListener('resize', render);

  load().catch(() => { $('#status').textContent = 'Could not reach the local server. Is it running (npm start)?'; });
})();
