#!/usr/bin/env node
/**
 * One-time, non-destructive import of a legacy data.json / backup JSON into PostgreSQL.
 * Usage: DATABASE_URL=... node scripts/import-json-to-postgres.js ./data.json
 */
const fs = require('fs');
const path = require('path');
const config = require('../src/config');

async function main() {
  const input = process.argv[2];
  if (!input) throw new Error('Cách dùng: node scripts/import-json-to-postgres.js <đường-dẫn-data.json>');
  if (!config.DATABASE_URL) throw new Error('Thiếu DATABASE_URL. Hãy đặt External Database URL trong môi trường chạy script.');
  const filename = path.resolve(process.cwd(), input);
  const parsed = JSON.parse(fs.readFileSync(filename, 'utf8'));
  const data = parsed && parsed.state ? parsed : (parsed && typeof parsed === 'object' ? { v: 0, state: parsed } : null);
  if (!data || !data.state || typeof data.state !== 'object' || Array.isArray(data.state)) {
    throw new Error('File JSON không có cấu trúc { v, state } hoặc state object hợp lệ.');
  }
  const version = Number.isInteger(Number(data.v)) && Number(data.v) >= 0 ? Number(data.v) : 0;
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: config.DATABASE_URL, ssl: config.DATABASE_SSL, max: 1, connectionTimeoutMillis: 15000 });
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS restaurant_app_state (
      id SMALLINT PRIMARY KEY CHECK (id = 1),
      version BIGINT NOT NULL DEFAULT 0,
      state_json JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    const exists = await pool.query('SELECT version FROM restaurant_app_state WHERE id = 1');
    if (exists.rowCount) {
      throw new Error(`PostgreSQL đã có dữ liệu (version=${exists.rows[0].version}). Không import đè. Hãy kiểm tra dữ liệu trước khi làm tiếp.`);
    }
    await pool.query(
      'INSERT INTO restaurant_app_state (id, version, state_json) VALUES (1, $1, $2::jsonb)',
      [version, JSON.stringify(data.state)]
    );
    console.log(`Import thành công: ${filename}`);
    console.log(`Version: ${version}; các nhánh state: ${Object.keys(data.state).join(', ')}`);
    console.log('File JSON gốc không bị thay đổi.');
  } finally {
    await pool.end();
  }
}

main().catch(err => {
  console.error('IMPORT FAILED:', err.message);
  process.exitCode = 1;
});
