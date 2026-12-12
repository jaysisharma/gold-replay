// Downloads free 1-minute XAU/USD history from Dukascopy, one file per month.
//
//   npm run fetch                    -> last 6 months up to now
//   npm run fetch -- 2025-01         -> from Jan 2025 up to now
//   npm run fetch -- 2025-01 2025-06 -> Jan 2025 to Jun 2025
//
// Files go to data/m1/YYYY-MM.json as [[time, open, high, low, close, volume], ...]
// A month is skipped only once it was saved after the month ended (so it is complete);
// the current month, and any month last saved while it was still running, is fetched
// again. New candles are merged into the saved ones, so a failed or short download
// never deletes data you already have.
import { getHistoricalRates } from 'dukascopy-node';
import fs from 'node:fs';
import path from 'node:path';

const OUT = path.resolve('data/m1');
fs.mkdirSync(OUT, { recursive: true });

const now = new Date();
const monthKey = (y, m) => `${y}-${String(m + 1).padStart(2, '0')}`;
const parseMonth = (s) => {
  const m = /^(\d{4})-(\d{2})$/.exec(s || '');
  if (!m) return null;
  return { y: +m[1], m: +m[2] - 1 };
};

let from = parseMonth(process.argv[2]);
let to = parseMonth(process.argv[3]) || { y: now.getUTCFullYear(), m: now.getUTCMonth() };
if (process.argv[2] && !from) {
  console.error('Month must look like 2025-01');
  process.exit(1);
}
if (!from) {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5, 1));
  from = { y: d.getUTCFullYear(), m: d.getUTCMonth() };
}

const months = [];
for (let d = new Date(Date.UTC(from.y, from.m, 1)); d <= new Date(Date.UTC(to.y, to.m, 1)); d.setUTCMonth(d.getUTCMonth() + 1)) {
  months.push({ y: d.getUTCFullYear(), m: d.getUTCMonth() });
}

const readRows = (file) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return []; }
};
// Write to a temp file and rename, so the app never reads a half-written month.
const writeAtomic = (file, text) => {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
};
let failed = 0;

for (const { y, m } of months) {
  const key = monthKey(y, m);
  const file = path.join(OUT, `${key}.json`);
  const start = new Date(Date.UTC(y, m, 1));
  const monthEnd = new Date(Date.UTC(y, m + 1, 1));
  let end = monthEnd;
  if (end > now) end = now;
  if (start >= now) continue;
  // Complete = saved at least an hour after the month ended (Dukascopy needs a moment).
  if (fs.existsSync(file) && fs.statSync(file).mtimeMs >= monthEnd.getTime() + 3600e3) {
    console.log(`${key}  complete, skipping`);
    continue;
  }
  process.stdout.write(`${key}  downloading... `);
  try {
    const rows = await getHistoricalRates({
      instrument: 'xauusd',
      dates: { from: start, to: end },
      timeframe: 'm1',
      priceType: 'bid',
      volumes: true,
      format: 'array',
      batchSize: 10,
      pauseBetweenBatchesMs: 500,
    });
    const fresh = rows
      .filter((r) => r && r.length >= 5 && r.slice(0, 5).every(Number.isFinite))
      .map(([t, o, h, l, c, v]) => [t, +o.toFixed(3), +h.toFixed(3), +l.toFixed(3), +c.toFixed(3), +(v || 0).toFixed(5)]);
    const old = fs.existsSync(file) ? readRows(file) : [];
    if (!fresh.length) {
      // Nothing came back: keep what we have (weekends and holidays have no bars either).
      if (old.length) console.log(`no new bars, kept ${old.length}`);
      else console.log('no bars');
      continue;
    }
    // Merge: newly downloaded bars win, saved bars the download missed are kept.
    const byTime = new Map(old.map((r) => [r[0], r]));
    for (const r of fresh) byTime.set(r[0], r);
    const merged = [...byTime.values()].sort((a, b) => a[0] - b[0]);
    writeAtomic(file, JSON.stringify(merged));
    console.log(`${merged.length} bars (${merged.length - old.length >= 0 ? '+' : ''}${merged.length - old.length})`);
  } catch (err) {
    failed++;
    console.log('failed');
    console.error(`  ${key}: ${err.message || err}`);
  }
}

const index = fs
  .readdirSync(OUT)
  .filter((f) => /^\d{4}-\d{2}\.json$/.test(f))
  .map((f) => f.replace('.json', ''))
  .sort();
writeAtomic(path.resolve('data/index.json'), JSON.stringify({ symbol: 'XAUUSD', source: 'Dukascopy (bid)', months: index }));
console.log(`\nAvailable months: ${index.join(', ') || 'none'}`);
if (failed) {
  console.error(`${failed} month${failed > 1 ? 's' : ''} failed to download. Your saved data is unchanged; try again later.`);
  process.exitCode = 1;
}
