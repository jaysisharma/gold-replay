// Near-live XAU/USD from Dukascopy's free tick feed.
//
// Dukascopy publishes ticks for the running hour within about a second, while its
// 1-minute candles lag a few minutes. So while a page has "Live" switched on, this
// polls the tick feed every few seconds, keeps the last two hours of ticks in memory,
// and writes each finished minute into data/m1/YYYY-MM.json (bid prices, like the
// history). A later "Get newest data" replaces those minutes with Dukascopy's own
// candles. Polling stops by itself shortly after no page asks for it.
import { getHistoricalRates } from 'dukascopy-node';
import fs from 'node:fs';
import path from 'node:path';

const MIN = 60000;
const POLL_MS = 3000;         // while ticks are arriving
const IDLE_POLL_MS = 30000;   // market closed (weekend, daily break): check now and then
const KEEP_MS = 2 * 3600e3;   // ticks kept in memory
const STOP_AFTER_MS = 30000;  // stop polling when no page has asked for this long
const SETTLE_MS = 5000;       // a minute counts as finished this long after it ends

export function createLive({ root, refreshData, isRefreshing }) {
  const dir = path.join(root, 'data/m1');
  let ticks = [];             // [time, bid, ask, volume], oldest first
  let state = 'off';          // off | starting | live | closed | error
  let message = '';
  let wantedAt = 0;           // last time a page asked
  let timer = null;
  let savedTo = 0;            // start of the minute after the last saved one
  let polling = false;

  const monthKey = (t) => new Date(t).toISOString().slice(0, 7);
  const readRows = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return []; } };
  const writeAtomic = (file, text) => { fs.writeFileSync(`${file}.tmp`, text); fs.renameSync(`${file}.tmp`, file); };

  // End of the saved history: the minute after the newest bar in the newest month file.
  function historyEnd() {
    const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}\.json$/.test(f)).sort() : [];
    for (let i = files.length - 1; i >= 0; i--) {
      const rows = readRows(path.join(dir, files[i]));
      if (rows.length) return rows[rows.length - 1][0] + MIN;
    }
    return 0;
  }

  // Group ticks into 1-minute bid candles: [time, open, high, low, close, volume].
  function toBars(list) {
    const out = [];
    for (const [t, b, , v] of list) {
      const m = t - (t % MIN);
      const last = out[out.length - 1];
      if (last && last[0] === m) { last[2] = Math.max(last[2], b); last[3] = Math.min(last[3], b); last[4] = b; last[5] += v; }
      else out.push([m, b, b, b, b, v]);
    }
    return out.map(([t, o, h, l, c, v]) => [t, +o.toFixed(3), +h.toFixed(3), +l.toFixed(3), +c.toFixed(3), +v.toFixed(5)]);
  }

  // Save finished minutes that aren't in the history files yet.
  function saveFinished(now) {
    if (isRefreshing()) return; // the downloader is writing the same files
    const done = toBars(ticks.filter((x) => x[0] >= savedTo && x[0] < now - SETTLE_MS - ((now - SETTLE_MS) % MIN)));
    if (!done.length) return;
    const byMonth = new Map();
    for (const r of done) {
      const k = monthKey(r[0]);
      if (!byMonth.has(k)) byMonth.set(k, []);
      byMonth.get(k).push(r);
    }
    let newMonth = false;
    for (const [k, rows] of byMonth) {
      const file = path.join(dir, `${k}.json`);
      if (!fs.existsSync(file)) newMonth = true;
      const byTime = new Map(readRows(file).map((r) => [r[0], r]));
      for (const r of rows) if (!byTime.has(r[0])) byTime.set(r[0], r); // never overwrite Dukascopy's own candles
      writeAtomic(file, JSON.stringify([...byTime.values()].sort((a, b) => a[0] - b[0])));
    }
    if (newMonth) {
      const months = fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}\.json$/.test(f)).map((f) => f.slice(0, 7)).sort();
      writeAtomic(path.join(root, 'data/index.json'), JSON.stringify({ symbol: 'XAUUSD', source: 'Dukascopy (bid)', months }));
    }
    savedTo = done[done.length - 1][0] + MIN;
  }

  async function poll() {
    timer = null;
    if (Date.now() - wantedAt > STOP_AFTER_MS) { state = 'off'; message = ''; return; }
    if (polling) return;
    polling = true;
    let next = POLL_MS;
    try {
      const now = Date.now();
      const from = Math.max(savedTo, now - KEEP_MS, ticks.length ? ticks[ticks.length - 1][0] - 2000 : 0);
      const rows = await getHistoricalRates({
        instrument: 'xauusd', dates: { from: new Date(from), to: new Date(now) },
        timeframe: 'tick', format: 'array', volumes: true, retryCount: 1,
      });
      const lastT = ticks.length ? ticks[ticks.length - 1][0] : 0;
      for (const r of rows) {
        // Dukascopy tick rows are [time, ask, bid, askVolume, bidVolume].
        if (r && r[0] > lastT && Number.isFinite(r[1]) && Number.isFinite(r[2])) ticks.push([r[0], r[2], r[1], r[4] || 0]);
      }
      ticks = ticks.filter((x) => x[0] >= now - KEEP_MS);
      saveFinished(now);
      const newest = ticks.length ? ticks[ticks.length - 1][0] : 0;
      if (now - newest > 5 * MIN) {
        state = 'closed';
        message = newest ? `No new prices since ${new Date(newest).toISOString().slice(0, 16).replace('T', ' ')} UTC: the market looks closed.` : 'No prices yet: the market looks closed.';
        next = IDLE_POLL_MS;
      } else {
        state = 'live';
        message = '';
      }
    } catch (err) {
      state = 'error';
      message = `Live prices unavailable: ${err.message || err}. Retrying…`;
      next = 10000;
    } finally {
      polling = false;
    }
    timer = setTimeout(poll, next);
  }

  async function start() {
    state = 'starting';
    message = 'Catching up on the newest candles…';
    try {
      // Fill everything up to a few minutes ago with Dukascopy's own candles first.
      if (Date.now() - historyEnd() > 10 * MIN) await refreshData();
    } catch (err) {
      console.error('Live catch-up failed:', err.message || err);
    }
    savedTo = historyEnd();
    ticks = [];
    poll();
  }

  return {
    // A page asks for ticks newer than `since`. Starts polling if it isn't running.
    get(since) {
      wantedAt = Date.now();
      if (state === 'off') start();
      const first = ticks.length ? ticks[0][0] : null;
      const out = ticks.filter((x) => x[0] > since);
      return {
        state, message,
        savedTo,                 // history files hold every minute before this
        first,                   // oldest tick in memory (older ones: reload the files)
        ticks: out.slice(-20000),
      };
    },
  };
}
