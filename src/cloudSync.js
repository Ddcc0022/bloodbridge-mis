/**
 * Persistent Cloud Snapshot Sync for BloodBridge MIS
 * Keeps SQLite data, registered mobile accounts, VAPID keys, and auth tokens
 * intact across Render container restarts / redeploys when DATABASE_URL is configured.
 */

const { Pool } = require('pg');

const TABLES_ORDER = [
  'settings',
  'hospitals',
  'admins',
  'donors',
  'push_subscriptions',
  'alerts',
  'alert_dispatches',
  'donation_logs'
];

function exportSnapshot(db) {
  const tables = {};
  for (const table of TABLES_ORDER) {
    tables[table] = db.prepare(`SELECT * FROM ${table}`).all();
  }
  return {
    version: 1,
    exported_at: new Date().toISOString(),
    tables
  };
}

function importSnapshot(db, snapshot) {
  if (!snapshot || !snapshot.tables || typeof snapshot.tables !== 'object') {
    throw new Error('Dữ liệu sao lưu không hợp lệ');
  }

  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('BEGIN IMMEDIATE;');
  try {
    // Clear in reverse dependency order
    for (const table of [...TABLES_ORDER].reverse()) {
      if (Array.isArray(snapshot.tables[table])) {
        db.exec(`DELETE FROM ${table};`);
      }
    }

    for (const table of TABLES_ORDER) {
      const rows = snapshot.tables[table];
      if (!Array.isArray(rows) || rows.length === 0) continue;

      const validCols = new Set(
        db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name)
      );

      for (const row of rows) {
        const cols = Object.keys(row).filter((c) => validCols.has(c));
        if (cols.length === 0) continue;
        const placeholders = cols.map(() => '?').join(', ');
        const stmt = db.prepare(
          `INSERT OR REPLACE INTO ${table} (${cols.join(', ')}) VALUES (${placeholders})`
        );
        stmt.run(...cols.map((c) => row[c]));
      }
    }

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

function createCloudSync(db, options = {}) {
  const databaseUrl = process.env.NEON_DATABASE_URL || process.env.DATABASE_URL || '';
  const onRestored = typeof options.onRestored === 'function' ? options.onRestored : null;

  let pool = null;
  let enabled = false;
  let timer = null;
  let lastSavedAt = null;

  if (databaseUrl) {
    const needsSsl = !databaseUrl.includes('localhost') && !databaseUrl.includes('127.0.0.1');
    pool = new Pool({
      connectionString: databaseUrl,
      ssl: needsSsl ? { rejectUnauthorized: false } : false,
      max: 2,
      connectionTimeoutMillis: 8000
    });
    enabled = true;
  }

  async function restoreFromCloud() {
    if (!enabled || !pool) return { restored: false, reason: 'no_database_url' };
    try {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS bloodbridge_snapshots (
          id INTEGER PRIMARY KEY,
          payload TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
      const res = await pool.query('SELECT payload, updated_at FROM bloodbridge_snapshots WHERE id = 1');
      if (res.rows.length > 0 && res.rows[0].payload) {
        const snapshot = JSON.parse(res.rows[0].payload);
        importSnapshot(db, snapshot);
        if (onRestored) onRestored();
        lastSavedAt = res.rows[0].updated_at;
        console.log(`[CloudSync] Restored database snapshot from PostgreSQL (${lastSavedAt})`);
        return { restored: true, updated_at: lastSavedAt };
      }
      // First deploy: save initial snapshot immediately
      await flushToCloud();
      return { restored: false, initialized: true };
    } catch (err) {
      console.warn('[CloudSync] Restore skipped/failed:', err.message);
      return { restored: false, error: err.message };
    }
  }

  async function flushToCloud() {
    if (!enabled || !pool) return false;
    try {
      const payload = JSON.stringify(exportSnapshot(db));
      const now = new Date().toISOString();
      await pool.query(
        `INSERT INTO bloodbridge_snapshots (id, payload, updated_at)
         VALUES (1, $1, $2)
         ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, updated_at = EXCLUDED.updated_at`,
        [payload, now]
      );
      lastSavedAt = now;
      return true;
    } catch (err) {
      console.warn('[CloudSync] Backup write failed:', err.message);
      return false;
    }
  }

  function scheduleBackup() {
    if (!enabled) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      flushToCloud().catch(() => {});
    }, 600);
  }

  async function close() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
      await flushToCloud();
    }
    if (pool) {
      await pool.end().catch(() => {});
    }
  }

  return {
    isEnabled: () => enabled,
    getLastSavedAt: () => lastSavedAt,
    restoreFromCloud,
    flushToCloud,
    scheduleBackup,
    close
  };
}

module.exports = { exportSnapshot, importSnapshot, createCloudSync };
