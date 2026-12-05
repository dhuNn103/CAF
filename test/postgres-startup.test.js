/** PostgreSQL startup must prefer an existing DB row over ephemeral local JSON/bootstrap env. */
const assert = require('node:assert/strict');
const Module = require('node:module');
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgresql://test.invalid/app';
process.env.DATA_FILE = 'test_postgres_startup_missing.json';
process.env.BACKUP_ENABLED = 'false';
delete process.env.ADMIN_PASSWORD;
delete process.env.MANAGER_PASSWORD;
delete process.env.WAITER_PASSWORD;
delete process.env.KITCHEN_PASSWORD;

const persistedState = { users: [{ u: 'existing-admin', role: 'admin', p: 'scrypt$' + 'a'.repeat(32) + '$' + 'b'.repeat(128) }], menu: [{ id: 1, name: 'Dữ liệu PostgreSQL' }], seq: 8 };
let createdSchema = false;
class FakePool {
  constructor(options) { this.options = options; this.handlers = {}; }
  on(name, handler) { this.handlers[name] = handler; }
  async query(sql) {
    if (sql.includes('CREATE TABLE IF NOT EXISTS restaurant_app_state')) {
      createdSchema = true;
      return { rowCount: 0, rows: [] };
    }
    if (sql.includes('SELECT version, state_json FROM restaurant_app_state')) {
      return { rowCount: 1, rows: [{ version: 12, state_json: persistedState }] };
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  }
}
const originalLoad = Module._load;
Module._load = function(request, parent, isMain) {
  if (request === 'pg') return { Pool: FakePool };
  return originalLoad.call(this, request, parent, isMain);
};

(async () => {
  const db = require('../src/db/database');
  await db.ready;
  assert.equal(createdSchema, true, 'schema should be ensured at startup');
  assert.equal(db.v, 12);
  assert.equal(db.state.menu[0].name, 'Dữ liệu PostgreSQL');
  assert.equal(db.state.users[0].u, 'existing-admin');
  assert.equal(db.state.users.length, 1, 'must not seed default accounts over an existing database');
  assert.equal(db.persistedVersion, 12);
  console.log('PostgreSQL startup tests: 1 PASS, 0 FAIL');
})().catch(err => {
  console.error(err);
  process.exitCode = 1;
}).finally(() => {
  Module._load = originalLoad;
});
