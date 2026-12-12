// Local SQLite database for Gold Replay (state/gold-replay.db), using Node's built-in
// node:sqlite. Drawings, trades and settings live here, so every browser that opens
// http://localhost:5179 sees the same chart and the same trade history.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export function openDb(stateDir) {
  fs.mkdirSync(stateDir, { recursive: true });
  const file = path.join(stateDir, 'gold-replay.db');
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS drawings (
      id TEXT PRIMARY KEY,
      data TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS trades (
      id INTEGER PRIMARY KEY,
      entry_time INTEGER NOT NULL,
      exit_time INTEGER,
      side TEXT NOT NULL,
      tf TEXT,
      session TEXT,
      r REAL,
      pts REAL,
      tags TEXT,
      note TEXT,
      data TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS trades_entry ON trades(entry_time);
    CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);

  const kvGet = db.prepare('SELECT value FROM kv WHERE key = ?');
  const kvSet = db.prepare('INSERT INTO kv(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const getKv = (k, def) => {
    const row = kvGet.get(k);
    return row ? JSON.parse(row.value) : def;
  };
  const setKv = (k, v) => kvSet.run(k, JSON.stringify(v));

  const upDrawing = db.prepare(`INSERT INTO drawings(id, data, updated_at) VALUES(?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at
    WHERE drawings.data <> excluded.data`);
  const delDrawing = db.prepare('DELETE FROM drawings WHERE id = ?');
  const upTrade = db.prepare(`INSERT INTO trades(id, entry_time, exit_time, side, tf, session, r, pts, tags, note, data, updated_at)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET entry_time = excluded.entry_time, exit_time = excluded.exit_time, side = excluded.side,
      tf = excluded.tf, session = excluded.session, r = excluded.r, pts = excluded.pts, tags = excluded.tags,
      note = excluded.note, data = excluded.data, updated_at = excluded.updated_at
    WHERE trades.data <> excluded.data`);
  const delTrade = db.prepare('DELETE FROM trades WHERE id = ?');
  const allDrawings = db.prepare('SELECT id, data FROM drawings');
  const allTrades = db.prepare('SELECT data FROM trades ORDER BY entry_time, id');
  const oneTrade = db.prepare('SELECT data FROM trades WHERE id = ?');

  const bump = () => {
    const rev = getKv('rev', 0) + 1;
    setKv('rev', rev);
    return rev;
  };
  const writeTrade = (t, now) => {
    if (!t || !Number.isFinite(Number(t.id)) || !Number.isFinite(Number(t.entryTime))) return;
    upTrade.run(
      Number(t.id), Number(t.entryTime), t.exitTime ?? null, String(t.side), t.tf ?? null, t.session ?? null,
      t.r ?? null, t.pts ?? null, JSON.stringify(t.tags || []), t.note ?? '', JSON.stringify(t), now,
    );
  };
  const tx = (fn) => {
    db.exec('BEGIN');
    try {
      const out = fn();
      db.exec('COMMIT');
      return out;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  };

  const api = {
    file,
    rev: () => getKv('rev', 0),

    getState() {
      const drawings = {};
      for (const r of allDrawings.all()) drawings[r.id] = JSON.parse(r.data);
      return {
        drawings,
        trades: allTrades.all().map((r) => JSON.parse(r.data)),
        settings: getKv('settings', {}),
        accounts: getKv('accounts', null),
        rev: getKv('rev', 0),
      };
    },

    // Upsert what the page sends and delete only what it explicitly removed, so two
    // windows never wipe each other's new drawings or trades.
    save({ drawings = {}, trades = [], settings, deleted = {} }) {
      return tx(() => {
        const now = Date.now();
        for (const [id, d] of Object.entries(drawings)) upDrawing.run(String(id), JSON.stringify(d), now);
        for (const t of trades) writeTrade(t, now);
        for (const id of deleted.drawings || []) delDrawing.run(String(id));
        for (const id of deleted.trades || []) delTrade.run(Number(id));
        if (settings && typeof settings === 'object') setKv('settings', settings);
        return bump();
      });
    },

    // Edit tags / note of one trade (used by the review page).
    patchTrade(id, patch) {
      return tx(() => {
        const row = oneTrade.get(Number(id));
        if (!row) return null;
        const t = JSON.parse(row.data);
        if (Array.isArray(patch.tags)) t.tags = patch.tags.map(String).slice(0, 30);
        if (typeof patch.note === 'string') t.note = patch.note.slice(0, 2000);
        writeTrade(t, Date.now());
        return { trade: t, rev: bump() };
      });
    },

    // Practice accounts (shared by the chart page and the terminal): { active, list: [...] }.
    // Stored apart from settings so a window with stale settings never overwrites them.
    saveAccounts(accounts) {
      return tx(() => {
        setKv('accounts', accounts);
        return bump();
      });
    },

    deleteTrade(id) {
      return tx(() => {
        delTrade.run(Number(id));
        return bump();
      });
    },

    // Copy the database to state/backups once a day; keep the newest 14.
    dailyBackup() {
      const dir = path.join(stateDir, 'backups');
      fs.mkdirSync(dir, { recursive: true });
      const target = path.join(dir, `gold-replay-${new Date().toISOString().slice(0, 10)}.db`);
      if (!fs.existsSync(target)) db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
      const old = fs.readdirSync(dir).filter((f) => /^gold-replay-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort().slice(0, -14);
      for (const f of old) fs.unlinkSync(path.join(dir, f));
    },
  };

  // One-time import of the old state/state.json.
  const legacy = path.join(stateDir, 'state.json');
  if (!getKv('importedJson', false) && fs.existsSync(legacy)) {
    try {
      const s = JSON.parse(fs.readFileSync(legacy, 'utf8'));
      api.save({ drawings: s.drawings || {}, trades: s.trades || [], settings: s.settings || {} });
      console.log(`Imported ${Object.keys(s.drawings || {}).length} drawings and ${(s.trades || []).length} trades from state.json`);
    } catch (err) {
      console.error('Could not import state.json:', err.message);
    }
    setKv('importedJson', true);
  }
  return api;
}
