// Economic news calendar for Gold Replay, from free public sources (no keys):
//
//   - FRED release calendar (St. Louis Fed): exact dates and times of US releases: jobs report,
//     CPI, PPI, PCE, GDP, retail sales, JOLTS, jobless claims and more. FRED lists times in US
//     Central time. Past years are kept once downloaded; the current and next year are re-read daily.
//   - Federal Reserve FOMC calendar: rate decisions (statement 14:00 New York), press conferences
//     (14:30) and minutes (14:00), including the meetings with new projections.
//   - ForexFactory's public weekly calendar feed: this week's events for every currency, with
//     impact, forecast and previous. Each download is kept, so this part builds up over time.
//
// Saved to data/news.json as { events: [{ t, cur, title, impact, src, forecast?, previous? }] }.
// Event times are UTC milliseconds. Release times are the scheduled times, which are known in
// advance, so showing them during a replay doesn't reveal the future (actual figures are not stored).
import fs from 'node:fs';
import path from 'node:path';

const UA = 'GoldReplay/1.0 (local backtesting app)';
const DAY = 86400e3;

// FRED releases that move gold. Impact follows the usual calendar ratings.
const FRED = [
  [50, 'Non-Farm Payrolls (jobs report)', 'High'],
  [10, 'CPI (inflation)', 'High'],
  [54, 'PCE inflation / personal income', 'High'],
  [53, 'GDP', 'High'],
  [9, 'Retail sales', 'High'],
  [46, 'PPI (producer prices)', 'Medium'],
  [192, 'JOLTS job openings', 'Medium'],
  [180, 'Unemployment claims', 'Medium'],
  [91, 'UoM consumer sentiment', 'Medium'],
  [95, 'Factory orders / durable goods', 'Low'],
  [27, 'Housing starts', 'Low'],
  [97, 'New home sales', 'Low'],
  [188, 'Import prices', 'Low'],
  [13, 'Industrial production', 'Low'],
];

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

function tzOffset(ms, zone) {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - ms;
}
// Wall-clock time in a zone -> UTC ms.
function zoned(y, mo, d, h, mi, zone) {
  const guess = Date.UTC(y, mo, d, h, mi);
  let t = guess - tzOffset(guess, zone);
  return guess - tzOffset(t, zone);
}
const decode = (s) => s.replace(/&amp;/g, '&').replace(/&#0?39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');
const textLines = (html) => decode(html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, '\n'))
  .split('\n').map((l) => l.trim()).filter(Boolean);

async function get(url) {
  const r = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`${r.status} from ${new URL(url).host}`);
  return r.text();
}

// FRED calendar page for one release and year: "Friday January 09, 2026", "Updated", "7:30 am", "Employment Situation".
async function fredYear(rid, year, title, impact) {
  const lines = textLines(await get(`https://fred.stlouisfed.org/releases/calendar?rid=${rid}&y=${year}`));
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday) (\w+) (\d{1,2}), (\d{4})$/.exec(lines[i]);
    if (!m) continue;
    const mo = MONTHS.indexOf(m[1].toLowerCase());
    if (mo < 0 || +m[3] !== year) continue;
    // The time is within the next couple of lines (after "Updated" / "Scheduled").
    let tm = null;
    for (let k = i + 1; k <= i + 3 && k < lines.length; k++) {
      tm = /^(\d{1,2}):(\d{2}) (am|pm)$/i.exec(lines[k]);
      if (tm) break;
    }
    if (!tm) continue;
    let h = +tm[1] % 12;
    if (tm[3].toLowerCase() === 'pm') h += 12;
    out.push({ t: zoned(year, mo, +m[2], h, +tm[2], 'America/Chicago'), cur: 'USD', title, impact, src: 'fred' });
  }
  return out;
}

// Federal Reserve FOMC calendar page (all years on one page).
async function fomcEvents() {
  const html = (await get('https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm')).replace(/\s+/g, ' ');
  const out = [];
  const panels = html.split(/<h4><a id="\d+">/).slice(1);
  for (const p of panels) {
    const ym = /^(\d{4}) FOMC Meetings/.exec(p);
    if (!ym) continue;
    const year = +ym[1];
    for (const row of p.split('fomc-meeting__month').slice(1)) {
      const mm = /<strong>([A-Za-z/]+)<\/strong>/.exec(row);
      const dm = /fomc-meeting__date[^>]*>([^<]+)</.exec(row);
      if (!mm || !dm) continue;
      const dates = dm[1].trim();
      if (/notation|unscheduled|cancel/i.test(dates)) continue;
      const months = mm[1].toLowerCase().split('/').map((x) => MONTHS.indexOf(x));
      const days = (dates.match(/\d+/g) || []).map(Number);
      if (!days.length || months.some((x) => x < 0)) continue;
      const lastDay = days[days.length - 1];
      const mo = months[months.length - 1];
      const proj = dates.includes('*');
      const decision = zoned(year, mo, lastDay, 14, 0, 'America/New_York');
      out.push({ t: decision, cur: 'USD', title: `FOMC rate decision${proj ? ' + projections' : ''}`, impact: 'High', src: 'fed' });
      if (/Press Conference/i.test(row)) out.push({ t: zoned(year, mo, lastDay, 14, 30, 'America/New_York'), cur: 'USD', title: 'FOMC press conference', impact: 'High', src: 'fed' });
      const min = /Released (\w+) (\d{1,2}), (\d{4})/.exec(row);
      if (min && MONTHS.indexOf(min[1].toLowerCase()) >= 0) {
        out.push({ t: zoned(+min[3], MONTHS.indexOf(min[1].toLowerCase()), +min[2], 14, 0, 'America/New_York'), cur: 'USD', title: 'FOMC minutes', impact: 'High', src: 'fed' });
      }
    }
  }
  return out;
}

// ForexFactory's weekly feed: [{ title, country, date: "2026-12-07T08:30:00-05:00", impact, forecast, previous }].
async function forexFactoryWeek() {
  const list = JSON.parse(await get('https://nfs.faireconomy.media/ff_calendar_thisweek.json'));
  return list
    .filter((e) => e && e.date && e.title && /^(High|Medium|Low|Holiday)$/.test(e.impact))
    .map((e) => ({
      t: Date.parse(e.date), cur: e.country, title: e.title, impact: e.impact, src: 'ff',
      ...(e.forecast ? { forecast: e.forecast } : {}), ...(e.previous ? { previous: e.previous } : {}),
    }))
    .filter((e) => Number.isFinite(e.t));
}

export function createNews({ root }) {
  const file = path.join(root, 'data/news.json');
  const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { fred: {}, events: [], fetched: {} }; } };
  let db = read();
  db.fred ||= {}; db.fetched ||= {}; db.events ||= [];
  let running = null;
  let lastError = '';

  const write = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(db));
    fs.renameSync(`${file}.tmp`, file);
  };

  // Years covered by the price data, plus the next one (schedules are published ahead).
  function years() {
    let months = [];
    try { months = JSON.parse(fs.readFileSync(path.join(root, 'data/index.json'), 'utf8')).months || []; } catch {}
    const now = new Date().getUTCFullYear();
    const first = months.length ? +months[0].slice(0, 4) : now;
    const out = [];
    for (let y = Math.min(first, now); y <= now + 1; y++) out.push(y);
    return out;
  }

  async function update() {
    const now = Date.now();
    const thisYear = new Date().getUTCFullYear();
    const errors = [];
    // FRED: past years once, the current and next year daily.
    for (const y of years()) {
      for (const [rid, title, impact] of FRED) {
        const key = `${rid}-${y}`;
        const done = db.fred[key];
        const fresh = done && (y < thisYear ? done.complete : now - done.at < DAY);
        if (fresh) continue;
        try {
          const evs = await fredYear(rid, y, title, impact);
          db.events = db.events.filter((e) => !(e.src === 'fred' && e.rid === rid && new Date(e.t).getUTCFullYear() === y));
          for (const e of evs) db.events.push({ ...e, rid });
          // A past year counts as complete once it was read after the year ended.
          db.fred[key] = { at: now, complete: now > Date.UTC(y + 1, 0, 7) };
        } catch (err) {
          errors.push(`FRED ${title} ${y}: ${err.message}`);
        }
        await new Promise((r) => setTimeout(r, 250)); // be gentle with FRED
      }
    }
    // Fed FOMC calendar: daily.
    if (!db.fetched.fed || now - db.fetched.fed > DAY) {
      try {
        const evs = await fomcEvents();
        if (evs.length) {
          db.events = db.events.filter((e) => e.src !== 'fed').concat(evs);
          db.fetched.fed = now;
        }
      } catch (err) { errors.push(`Fed calendar: ${err.message}`); }
    }
    // ForexFactory weekly feed: at most every 2 hours. Events of the downloaded week are replaced
    // (times and forecasts can change); earlier weeks are kept.
    if (!db.fetched.ff || now - db.fetched.ff > 2 * 3600e3) {
      try {
        const evs = await forexFactoryWeek();
        if (evs.length) {
          const lo = Math.min(...evs.map((e) => e.t)) - 3600e3, hi = Math.max(...evs.map((e) => e.t)) + 3600e3;
          db.events = db.events.filter((e) => !(e.src === 'ff' && e.t >= lo && e.t <= hi)).concat(evs);
          db.fetched.ff = now;
        }
      } catch (err) {
        errors.push(`ForexFactory feed: ${err.message}`);
        db.fetched.ff = now - 90 * 60e3; // try again in about 30 minutes (the feed rate-limits)
      }
    }
    db.events.sort((a, b) => a.t - b.t);
    db.updated = now;
    lastError = errors.join(' · ');
    write();
    if (errors.length) console.error('News update:', lastError);
    return { count: db.events.length, errors };
  }

  return {
    // Start an update in the background (or join the running one).
    refresh() {
      if (!running) running = update().catch((err) => { lastError = String(err.message || err); }).finally(() => { running = null; });
      return running;
    },
    // Events for the pages. Where ForexFactory has USD events at a time, those replace FRED's
    // entries at the same minute (they are more detailed and carry forecasts).
    list() {
      const ffUsd = new Set(db.events.filter((e) => e.src === 'ff' && e.cur === 'USD').map((e) => Math.round(e.t / 60e3)));
      const events = db.events
        .filter((e) => !(e.src === 'fred' && ffUsd.has(Math.round(e.t / 60e3))))
        .map(({ rid, ...e }) => e);
      return { updated: db.updated || null, updating: !!running, error: lastError, events };
    },
  };
}
