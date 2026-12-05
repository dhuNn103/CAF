/**
 * PostgreSQL adapter contract tests using a deterministic fake Pool.
 * Real Render/PostgreSQL connectivity is covered by the optional deployment smoke test.
 */
const assert = require('node:assert/strict');
process.env.NODE_ENV = 'test';
process.env.DATA_FILE = 'test_postgres_adapter.json';
process.env.BACKUP_ENABLED = 'false';
process.env.ADMIN_PASSWORD = 'Test-Admin@2026!';
process.env.MANAGER_PASSWORD = 'Test-Manager@2026!';
process.env.WAITER_PASSWORD = 'Test-Waiter@2026!';
process.env.KITCHEN_PASSWORD = 'Test-Kitchen@2026!';

const db = require('../src/db/database');

(async () => {
  await db.ready;
  db.usePostgres = true;
  db.persistQueue = Promise.resolve();
  db.saveTimer = null;

  let row = { version: 7, state_json: { menu: [{ id: 1, name: 'Từ PostgreSQL' }], users: [] } };
  db.persistedVersion = 6;
  db.dirty = false;
  db.pool = {
    async query(sql, params) {
      if (sql.includes('SELECT version, state_json')) return { rowCount: 1, rows: [row] };
      if (sql.includes('SELECT version FROM')) return { rowCount: 1, rows: [{ version: row.version }] };
      if (sql.includes('UPDATE restaurant_app_state')) {
        if (Number(params[2]) !== Number(row.version)) return { rowCount: 0, rows: [] };
        row = { version: Number(params[0]), state_json: JSON.parse(params[1]) };
        return { rowCount: 1, rows: [] };
      }
      throw new Error(`Unexpected SQL in test: ${sql}`);
    }
  };

  const refreshed = await db.refreshPostgresIfChanged();
  assert.equal(refreshed, true, 'remote version should refresh local cache');
  assert.equal(db.v, 7);
  assert.equal(db.state.menu[0].name, 'Từ PostgreSQL');

  db.data = { v: 8, state: { menu: [{ id: 2, name: 'Bản ghi cũ trên instance' }] } };
  db.persistedVersion = 7;
  db.dirty = true;
  row = { version: 9, state_json: { menu: [{ id: 3, name: 'Bản ghi mới từ instance khác' }], users: [] } };

  await assert.rejects(db.persistPostgres(), err => err.code === 'PERSISTENCE_CONFLICT');
  assert.equal(db.v, 9, 'conflict must reload the committed version');
  assert.equal(db.state.menu[0].name, 'Bản ghi mới từ instance khác', 'stale local mutation must not overwrite committed data');
  assert.equal(db.dirty, false, 'conflict recovery must clear the stale dirty flag');

  db.data = { v: 10, state: { menu: [{ id: 4, name: 'Ghi thành công' }] } };
  db.persistedVersion = 9;
  db.dirty = true;
  await db.persistPostgres();
  assert.equal(row.version, 10);
  assert.equal(row.state_json.menu[0].name, 'Ghi thành công');
  assert.equal(db.dirty, false);

  db.usePostgres = false;
  db.pool = null;
  console.log('PostgreSQL adapter tests: 3 PASS, 0 FAIL');
})().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
