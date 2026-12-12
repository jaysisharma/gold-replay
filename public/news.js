// Economic news calendar, shared by the chart, terminal, heat map and review pages.
// Events come from the local server (/api/news): scheduled release times from FRED, the Fed's
// FOMC calendar and ForexFactory's weekly feed. Times are known in advance, so showing them in a
// replay doesn't reveal the future.
window.GRNews = (() => {
  const RANK = { High: 3, Medium: 2, Low: 1, Holiday: 0 };
  const COLORS = { High: '#f23645', Medium: '#ff9800', Low: '#e5c74b', Holiday: '#787b86' };
  const LEVELS = { High: 'High impact only', Medium: 'High + medium', Low: 'All' };
  let data = { events: [], updated: null };

  async function load() {
    try {
      const r = await fetch('/api/news', { cache: 'no-store' });
      if (r.ok) data = await r.json();
    } catch {}
    return data;
  }
  const all = () => data.events || [];
  const info = () => data;

  // minImpact: 'High' | 'Medium' | 'Low'; cur: 'USD' | 'all'.
  function filter(events, { minImpact = 'High', cur = 'USD' } = {}) {
    const min = RANK[minImpact] ?? 3;
    return events.filter((e) => (RANK[e.impact] ?? 0) >= min && (cur === 'all' || e.cur === cur));
  }
  // Index of the first event at or after t (events sorted by time).
  function lowerBound(events, t) {
    let lo = 0, hi = events.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (events[m].t < t) lo = m + 1; else hi = m; }
    return lo;
  }
  function between(events, a, b) { // a <= t < b
    const out = [];
    for (let i = lowerBound(events, a); i < events.length && events[i].t < b; i++) out.push(events[i]);
    return out;
  }
  const next = (events, t) => events[lowerBound(events, t)] || null;

  // Short labels for the chart.
  const SHORT = [
    [/non-?farm|jobs report/i, 'NFP'], [/fomc minutes/i, 'FOMC min'], [/fomc press/i, 'Powell'], [/fomc|federal funds|rate decision/i, 'FOMC'],
    [/core pce|pce/i, 'PCE'], [/core cpi|cpi/i, 'CPI'], [/ppi/i, 'PPI'], [/gdp/i, 'GDP'], [/retail sales/i, 'Retail'],
    [/jolts/i, 'JOLTS'], [/unemployment claims|jobless/i, 'Claims'], [/unemployment rate/i, 'Unemp'], [/ism.*manufacturing/i, 'ISM mfg'],
    [/ism.*services/i, 'ISM svc'], [/consumer sentiment|uom|michigan/i, 'UoM'], [/adp/i, 'ADP'], [/average hourly/i, 'AHE'],
    [/powell|fed chair/i, 'Powell'],
  ];
  function short(e) {
    for (const [re, s] of SHORT) if (re.test(e.title)) return e.cur === 'USD' ? s : `${e.cur} ${s}`;
    const t = e.title.length > 14 ? e.title.slice(0, 13) + '…' : e.title;
    return e.cur === 'USD' ? t : `${e.cur} ${t}`;
  }
  const worst = (list) => list.reduce((w, e) => ((RANK[e.impact] ?? 0) > (RANK[w.impact] ?? 0) ? e : w), list[0]);

  // Group events by the candle they fall in: [{ t: candleStart, events }].
  function byCandle(events, snap) {
    const groups = new Map();
    for (const e of events) {
      const k = snap(e.t);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(e);
    }
    return [...groups.entries()].map(([t, evs]) => ({ t, events: evs }));
  }

  // A thin vertical line at the candle with a small tag at the top.
  function registerOverlay(kc) {
    kc.registerOverlay({
      name: 'newsLine',
      totalStep: 2,
      needDefaultPointFigure: false,
      needDefaultXAxisFigure: false,
      needDefaultYAxisFigure: false,
      createPointFigures: ({ overlay, coordinates, bounding }) => {
        if (!coordinates.length) return [];
        const d = overlay.extendData || {};
        const x = coordinates[0].x;
        const col = d.color || COLORS.High;
        return [
          { type: 'line', ignoreEvent: true, attrs: { coordinates: [{ x, y: 38 }, { x, y: bounding.height }] }, styles: { color: col + '88', size: 1, style: 'dashed', dashedValue: [3, 3] } },
          {
            // Below the chart's price legend row.
            type: 'text', ignoreEvent: true,
            attrs: { x, y: 22, text: d.text, align: 'center', baseline: 'top' },
            styles: { color: '#fff', size: 10, backgroundColor: col, borderRadius: 2, paddingLeft: 3, paddingRight: 3, paddingTop: 1, paddingBottom: 1 },
          },
        ];
      },
    });
  }

  // Draw news lines for events between `from` and `to` (candle start times), snapped to candles.
  // Returns a signature so callers can skip redrawing when nothing changed.
  function draw(chart, events, { from, to, snap, groupId = 'news', last = '' }) {
    const groups = byCandle(between(events, from, to), snap);
    const sig = groups.map((g) => g.t + ':' + g.events.length).join('|');
    if (sig === last) return sig;
    chart.removeOverlay({ groupId });
    for (const g of groups) {
      const w = worst(g.events);
      const names = [...new Set(g.events.filter((e) => e.impact === w.impact).map(short))];
      const text = names.length > 2 ? `${names.slice(0, 2).join(' · ')} +${names.length - 2}` : names.join(' · ');
      chart.createOverlay({
        name: 'newsLine', groupId, lock: true, zLevel: -1,
        points: [{ timestamp: g.t, value: 0 }], extendData: { color: COLORS[w.impact], text },
      });
    }
    return sig;
  }
  function clear(chart, groupId = 'news') { chart.removeOverlay({ groupId }); }

  // Hover tooltip: lists the news inside the candle under the crosshair.
  function attachTooltip(chart, container, getEvents, candleRange, fmtTime) {
    const tip = document.createElement('div');
    tip.className = 'newstip hidden';
    if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
    container.appendChild(tip);
    chart.subscribeAction('onCrosshairChange', (p) => {
      const k = p && p.kLineData;
      const evs = k ? getEvents() : null;
      if (!k || !evs || !evs.length) return tip.classList.add('hidden');
      const [a, b] = candleRange(k.timestamp);
      const list = between(evs, a, b);
      if (!list.length) return tip.classList.add('hidden');
      tip.innerHTML = '<b>News in this candle</b>' + list.slice(0, 8).map((e) => line(e, fmtTime)).join('') + (list.length > 8 ? `<div class="muted">+${list.length - 8} more</div>` : '');
      tip.classList.remove('hidden');
      const x = p.x ?? 0;
      const w = tip.offsetWidth;
      tip.style.left = `${Math.max(4, Math.min(container.clientWidth - w - 70, x + 14))}px`;
      tip.style.top = '40px';
    });
    container.addEventListener('mouseleave', () => tip.classList.add('hidden'));
  }
  const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function line(e, fmtTime) {
    const extra = [e.forecast && `forecast ${e.forecast}`, e.previous && `previous ${e.previous}`].filter(Boolean).join(' · ');
    return `<div class="nrow"><i style="background:${COLORS[e.impact] || '#787b86'}"></i><span>${esc(fmtTime(e.t))}</span> <span class="ncur">${esc(e.cur)}</span> ${esc(e.title)}${extra ? `<div class="muted nx">${esc(extra)}</div>` : ''}</div>`;
  }

  return { load, all, info, filter, between, next, short, worst, byCandle, registerOverlay, draw, clear, attachTooltip, line, COLORS, RANK, LEVELS };
})();
