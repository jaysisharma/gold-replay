// Local server for Gold Replay. Serves the app and the downloaded data, and keeps
// drawings, trades and settings in a local SQLite database (state/gold-replay.db).
//   npm start  ->  http://localhost:5179
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { openDb } from './db.mjs';
import { createLive } from './live.mjs';
import { createNews } from './news.mjs';

const ROOT = path.dirname(new URL(import.meta.url).pathname);
const PORT = Number(process.env.PORT) || 5179;
const STATE_DIR = path.join(ROOT, 'state');
const db = openDb(STATE_DIR);
db.dailyBackup();
setInterval(() => { try { db.dailyBackup(); } catch (err) { console.error('Backup failed:', err.message); } }, 6 * 3600 * 1000);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function sendFile(res, file) {
  fs.readFile(file, (err, buf) => {
    if (err) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('Not found');
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(buf);
  });
}

function sendJson(res, code, obj) {
  res.writeHead(code, { 'content-type': TYPES['.json'], 'cache-control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function readJson(req, res, handle) {
  let body = '';
  req.on('data', (c) => {
    body += c;
    if (body.length > 20e6) req.destroy();
  });
  req.on('end', () => {
    let data;
    try {
      data = JSON.parse(body);
    } catch {
      return sendJson(res, 400, { error: 'Invalid JSON' });
    }
    try {
      handle(data);
    } catch (err) {
      console.error(err);
      sendJson(res, 500, { error: String(err.message || err) });
    }
  });
}

// Resolve a URL path inside a base folder, refusing anything that escapes it.
function safeJoin(base, urlPath) {
  let decoded;
  try { decoded = decodeURIComponent(urlPath); } catch { return null; }
  const full = path.resolve(base, '.' + decoded);
  return full.startsWith(base + path.sep) || full === base ? full : null;
}

// One refresh at a time; callers that arrive mid-download share its result.
let refreshing = null;
function refreshData() {
  if (refreshing) return refreshing;
  let from;
  try {
    const months = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/index.json'), 'utf8')).months || [];
    // Start one month back: the previous month may have been saved before it ended.
    from = months[Math.max(0, months.length - 2)];
  } catch {}
  const args = [path.join(ROOT, 'fetch-data.mjs')];
  if (from) args.push(from);
  refreshing = new Promise((resolve, reject) => {
    execFile(process.execPath, args, { cwd: ROOT, timeout: 10 * 60 * 1000 }, (err, stdout, stderr) => {
      refreshing = null;
      if (err) reject(new Error(stderr || err.message));
      else resolve(stdout.trim());
    });
  });
  return refreshing;
}

const live = createLive({ root: ROOT, refreshData, isRefreshing: () => !!refreshing });
// Economic calendar: update in the background at start and every 3 hours.
const news = createNews({ root: ROOT });
news.refresh();
setInterval(() => news.refresh(), 3 * 3600e3);

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;

  if (p === '/api/state' && req.method === 'GET') return sendJson(res, 200, db.getState());
  if (p === '/api/rev' && req.method === 'GET') return sendJson(res, 200, { rev: db.rev() });

  if (p === '/api/state' && req.method === 'PUT') {
    return readJson(req, res, (body) => sendJson(res, 200, { rev: db.save(body) }));
  }

  if (p === '/api/accounts' && req.method === 'PUT') {
    return readJson(req, res, (body) => {
      if (!body || !Array.isArray(body.list)) return sendJson(res, 400, { error: 'Expected { active, list }' });
      return sendJson(res, 200, { rev: db.saveAccounts({ active: body.active, list: body.list.slice(0, 50) }) });
    });
  }

  // One trade: edit tags / note, or delete (review page).
  const tm = /^\/api\/trades\/(\d+)$/.exec(p);
  if (tm && req.method === 'PATCH') {
    return readJson(req, res, (body) => {
      const out = db.patchTrade(tm[1], body);
      return out ? sendJson(res, 200, out) : sendJson(res, 404, { error: 'No such trade' });
    });
  }
  if (tm && req.method === 'DELETE') return sendJson(res, 200, { rev: db.deleteTrade(tm[1]) });

  // Download the newest candles (refreshes the current month, fills any missing months).
  if (p === '/api/refresh' && req.method === 'POST') {
    refreshData().then(
      (out) => { res.writeHead(200, { 'content-type': TYPES['.json'] }); res.end(JSON.stringify({ ok: true, log: out })); },
      (err) => { res.writeHead(500, { 'content-type': TYPES['.json'] }); res.end(JSON.stringify({ ok: false, error: String(err.message || err) })); },
    );
    return;
  }

  // Near-live prices: ticks newer than ?since= (ms). Asking keeps the live feed running.
  if (p === '/api/live' && req.method === 'GET') return sendJson(res, 200, live.get(Number(url.searchParams.get('since')) || 0));

  // Economic news calendar (scheduled times; see news.mjs).
  if (p === '/api/news' && req.method === 'GET') return sendJson(res, 200, news.list());
  if (p === '/api/news/refresh' && req.method === 'POST') {
    news.refresh().then(() => sendJson(res, 200, news.list()));
    return;
  }

  if (p === '/vendor/klinecharts.js') {
    return sendFile(res, path.join(ROOT, 'node_modules/klinecharts/dist/umd/klinecharts.min.js'));
  }

  if (p.startsWith('/data/')) {
    const file = safeJoin(path.join(ROOT, 'data'), p.slice('/data'.length));
    return file ? sendFile(res, file) : (res.writeHead(403), res.end());
  }

  const file = safeJoin(path.join(ROOT, 'public'), p === '/' ? '/index.html' : p);
  return file ? sendFile(res, file) : (res.writeHead(403), res.end());
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Gold Replay running at http://localhost:${PORT}  (database: ${db.file})`);
});
