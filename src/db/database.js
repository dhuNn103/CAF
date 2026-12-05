const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const EventEmitter = require('events');
const config = require('../config');
const logger = require('../logger');
const backupManager = require('./backup');
const { sanitizeImageFields, findUnsafeImageField } = require('../utils/image-url');

class Database extends EventEmitter {
  constructor() {
    super();
    this.dataFile = config.DATA_FILE;
    this.tmpFile = config.DATA_FILE + '.tmp';
    this.data = { v: 0, state: null };
    this.saveTimer = null;
    this.isWriting = false;
    this.hasPendingWrite = false;
    this.writePromise = null;
    this.resolveWrite = null;
    this.cachedJson = null;
    this.usePostgres = Boolean(config.DATABASE_URL);
    this.pool = null;
    this.persistedVersion = null;
    this.dirty = false;
    this.persistQueue = Promise.resolve();

    // Load the legacy JSON snapshot synchronously first. If PostgreSQL is configured,
    // initPostgres() replaces it with the authoritative database state before HTTP starts.
    this.init();
    this.ready = this.usePostgres ? this.initPostgres() : Promise.resolve();
  }

  hashPassword(password) {
    const salt = crypto.randomBytes(16);
    const derived = crypto.scryptSync(String(password), salt, 64);
    return `scrypt$${salt.toString('hex')}$${derived.toString('hex')}`;
  }

  createDefaultUser(name, u, p, role, ph = '', em = '') {
    return { name, u, p: this.hashPassword(p), role, ph, em, st: 'active', t: Date.now() };
  }

  migratePasswordHashes() {
    const users = this.data && this.data.state && this.data.state.users;
    if (!Array.isArray(users)) return false;
    let changed = false;
    for (const user of users) {
      if (!user || typeof user.p !== 'string') continue;
      if (/^scrypt\$[a-f0-9]{32}\$[a-f0-9]{128}$/i.test(user.p)) continue;
      user.p = this.hashPassword(user.p);
      changed = true;
    }
    if (changed) {
      logger.warn('Đã chuyển mật khẩu dạng cũ sang scrypt hash. Hãy đổi toàn bộ mật khẩu mặc định.');
      this.bump();
    }
    return changed;
  }

  migrateBackupPasswordHashes() {
    const dirs = [config.BACKUP_DIR, path.join(path.resolve(__dirname, '..', '..'), 'data', 'backups')];
    let migratedFiles = 0;
    for (const dir of dirs) {
      if (!fs.existsSync(dir)) continue;
      let files = [];
      try { files = fs.readdirSync(dir); } catch (_) { continue; }
      for (const filename of files) {
        if (!filename.endsWith('.json')) continue;
        const fullPath = path.join(dir, filename);
        try {
          const backup = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
          const users = backup && backup.state && backup.state.users;
          if (!Array.isArray(users)) continue;
          let changed = false;
          for (const user of users) {
            if (!user || typeof user.p !== 'string') continue;
            if (/^scrypt\$[a-f0-9]{32}\$[a-f0-9]{128}$/i.test(user.p)) continue;
            user.p = this.hashPassword(user.p);
            changed = true;
          }
          if (changed) {
            fs.writeFileSync(fullPath, JSON.stringify(backup, null, 2), { encoding: 'utf8', mode: 0o600 });
            try { fs.chmodSync(fullPath, 0o600); } catch (_) {}
            migratedFiles++;
          }
        } catch (err) {
          logger.warn(`Bỏ qua bản sao lưu không đọc được ${filename}: ${err.message}`);
        }
      }
    }
    if (migratedFiles) logger.warn(`Đã băm mật khẩu trong ${migratedFiles} tệp backup cũ.`);
    return migratedFiles;
  }

  getDefaultUsers() {
    return [
      this.createDefaultUser('Quản trị viên', 'admin', config.ADMIN_PASSWORD, 'admin', '0327584228', 'admin@gmail.com'),
      this.createDefaultUser('Nguyễn Quản Lý', 'quanly', config.MANAGER_PASSWORD, 'manager', '0912345678', 'quanly@huongviviet.vn'),
      this.createDefaultUser('Trần Phục Vụ', 'phucvu', config.WAITER_PASSWORD, 'waiter', '0923456789', 'phucvu@huongviviet.vn'),
      this.createDefaultUser('Lê Bếp', 'bep', config.KITCHEN_PASSWORD, 'kitchen', '0934567890', 'bep@huongviviet.vn')
    ];
  }

  init() {
    let loaded = false;

    // 1. Try reading the main data file
    if (fs.existsSync(this.dataFile)) {
      try {
        const raw = fs.readFileSync(this.dataFile, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          this.data = parsed;
          this.cachedJson = raw;
          loaded = true;
          logger.info(`Đã nạp dữ liệu từ ${path.basename(this.dataFile)} (phiên bản v${this.data.v || 0})`);
        }
      } catch (err) {
        logger.error(`Tệp dữ liệu ${this.dataFile} bị hỏng hoặc không đọc được:`, err.message);
      }
    }

    // 2. If main file failed, try reading .tmp file
    if (!loaded && fs.existsSync(this.tmpFile)) {
      try {
        const raw = fs.readFileSync(this.tmpFile, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          this.data = parsed;
          this.cachedJson = raw;
          loaded = true;
          logger.warn(`Đã khôi phục dữ liệu từ tệp tạm ${path.basename(this.tmpFile)}`);
          fs.copyFileSync(this.tmpFile, this.dataFile);
        }
      } catch (_) {}
    }

    // 3. Fallback: default state
    if (!loaded && !this.usePostgres && (!config.ADMIN_PASSWORD || !config.MANAGER_PASSWORD || !config.WAITER_PASSWORD || !config.KITCHEN_PASSWORD)) {
      throw new Error('Thiếu mật khẩu khởi tạo. Hãy cấu hình ADMIN_PASSWORD, MANAGER_PASSWORD, WAITER_PASSWORD và KITCHEN_PASSWORD trong .env.');
    }
    if (!loaded || !this.data || !this.data.state) {
      if (!this.data) this.data = { v: 0, state: null };
      if (!this.data.state) {
        // With PostgreSQL, wait until we know whether the database already has a
        // valid row before requiring bootstrap credentials or creating defaults.
        this.data.state = this.usePostgres ? { users: [], seq: 1 } : { users: this.getDefaultUsers() };
      }
      if (!this.usePostgres) logger.info('Khởi tạo dữ liệu người dùng mặc định (admin/quanly/phucvu/bep).');
    }

    // Ensure version and sequence number integrity
    this.data.v = Number.isInteger(this.data.v) ? this.data.v : 0;
    if (this.data.state && typeof this.data.state === 'object') {
      if (typeof this.data.state.seq !== 'number') {
        this.data.state.seq = 1;
      }

      // JSON-only bootstrap adjustments must not touch a PostgreSQL migration snapshot.
      const resetPwd = !this.usePostgres && process.env.RESET_ADMIN_PASSWORD;
      if (resetPwd && Array.isArray(this.data.state.users)) {
        const adminUser = this.data.state.users.find(u => u.u === 'admin' || u.role === 'admin');
        if (adminUser) {
          adminUser.p = this.hashPassword(String(resetPwd));
          adminUser.st = 'active';
          logger.info('Đã đặt lại mật khẩu Admin từ RESET_ADMIN_PASSWORD trong JSON.');
          this.bump();
        }
      }

      // Ensure default users have phone and email for recovery (JSON mode only).
      if (!this.usePostgres && Array.isArray(this.data.state.users)) {
        const defaults = this.getDefaultUsers();
        let updatedAny = false;
        for (const def of defaults) {
          const existing = this.data.state.users.find(u => u.u === def.u);
          if (existing) {
            if (!existing.ph && def.ph) { existing.ph = def.ph; updatedAny = true; }
            if (!existing.em && def.em) { existing.em = def.em; updatedAny = true; }
          }
        }
        if (updatedAny) this.bump();
      }
    }

    // When PostgreSQL is enabled, the JSON file is only a migration/recovery source.
    // Never mutate it or schedule a write before the authoritative database is loaded.
    if (!this.usePostgres) {
      this.migratePasswordHashes();
      this.migrateBackupPasswordHashes();
      if (sanitizeImageFields(this.data.state)) {
        logger.warn('Đã loại bỏ URL ảnh không an toàn khỏi dữ liệu đã lưu.');
        this.bump();
      }
      backupManager.startScheduled(() => this.data);
    }
  }

  async initPostgres() {
    const { Pool } = require('pg');
    this.pool = new Pool({
      connectionString: config.DATABASE_URL,
      ssl: config.DATABASE_SSL,
      max: 5,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 15000,
      keepAlive: true
    });
    this.pool.on('error', err => logger.error('Lỗi kết nối PostgreSQL nhàn rỗi:', err.message));

    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS restaurant_app_state (
        id SMALLINT PRIMARY KEY CHECK (id = 1),
        version BIGINT NOT NULL DEFAULT 0,
        state_json JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    let result = await this.pool.query('SELECT version, state_json FROM restaurant_app_state WHERE id = 1');
    if (result.rowCount === 0) {
      // One-time, non-destructive import: keep data.json untouched as a recovery copy.
      // Existing PostgreSQL installations must start without bootstrap passwords; only
      // an actually empty database needs secure first-run credentials.
      const hasLegacyUsers = this.data && this.data.state && Array.isArray(this.data.state.users) && this.data.state.users.length > 0;
      if (!hasLegacyUsers && (!config.ADMIN_PASSWORD || !config.MANAGER_PASSWORD || !config.WAITER_PASSWORD || !config.KITCHEN_PASSWORD)) {
        throw new Error('PostgreSQL chưa có dữ liệu. Hãy cấu hình đủ ADMIN_PASSWORD, MANAGER_PASSWORD, WAITER_PASSWORD và KITCHEN_PASSWORD để khởi tạo tài khoản lần đầu.');
      }
      const legacy = hasLegacyUsers ? this.data : { v: 0, state: { users: this.getDefaultUsers(), seq: 1 } };
      await this.pool.query(
        `INSERT INTO restaurant_app_state (id, version, state_json) VALUES (1, $1, $2::jsonb) ON CONFLICT (id) DO NOTHING`,
        [Number(legacy.v) || 0, JSON.stringify(legacy.state)]
      );
      logger.info('Đã nhập dữ liệu JSON cũ vào PostgreSQL (nếu bảng còn trống); tệp JSON gốc được giữ nguyên.');
      result = await this.pool.query('SELECT version, state_json FROM restaurant_app_state WHERE id = 1');
    }

    if (!result.rows[0]) throw new Error('Không thể khởi tạo hoặc đọc restaurant_app_state trong PostgreSQL.');
    this.data = { v: Number(result.rows[0].version) || 0, state: result.rows[0].state_json };
    this.persistedVersion = this.data.v;
    this.dirty = false;
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; }
    if (!this.data.state || typeof this.data.state !== 'object') {
      throw new Error('Dữ liệu state trong PostgreSQL không hợp lệ; dừng khởi động để tránh ghi đè dữ liệu.');
    }

    // Honor the existing emergency password-reset environment variable on the authoritative DB state.
    const resetPwd = process.env.RESET_ADMIN_PASSWORD;
    if (resetPwd && Array.isArray(this.data.state.users)) {
      const adminUser = this.data.state.users.find(u => u.u === 'admin' || u.role === 'admin');
      if (adminUser) {
        adminUser.p = this.hashPassword(String(resetPwd));
        adminUser.st = 'active';
        this.data.v += 1;
        this.dirty = true;
        logger.info('Đã đặt lại mật khẩu Admin từ RESET_ADMIN_PASSWORD trong PostgreSQL.');
      }
    }

    // Apply safe legacy migrations to the authoritative PostgreSQL state.
    const passwordsMigrated = this.migratePasswordHashes();
    const imagesSanitized = sanitizeImageFields(this.data.state);
    if (imagesSanitized && !passwordsMigrated) { this.data.v += 1; this.dirty = true; }
    if (this.dirty) await this.persistPostgres();
    backupManager.startScheduled(() => this.data);
    logger.info(`Đã kết nối PostgreSQL và nạp dữ liệu (phiên bản v${this.data.v}).`);
  }

  async refreshPostgresIfChanged() {
    if (!this.usePostgres || !this.pool || this.dirty) return false;
    const result = await this.pool.query('SELECT version, state_json FROM restaurant_app_state WHERE id = 1');
    if (!result.rows || !result.rows[0]) {
      throw new Error('Không tìm thấy trạng thái nhà hàng trong PostgreSQL.');
    }
    const remoteVersion = Number(result.rows[0].version) || 0;
    if (remoteVersion === Number(this.persistedVersion)) return false;
    const remoteState = result.rows[0].state_json;
    if (!remoteState || typeof remoteState !== 'object') {
      throw new Error('Dữ liệu state mới trên PostgreSQL không hợp lệ.');
    }
    this.data = { v: remoteVersion, state: remoteState };
    this.persistedVersion = remoteVersion;
    this.dirty = false;
    this.cachedJson = null;
    this.emit('bump', remoteVersion);
    logger.info(`Đã đồng bộ trạng thái mới từ PostgreSQL (phiên bản v${remoteVersion}).`);
    return true;
  }

  async persistPostgres() {
    if (!this.usePostgres || !this.pool) return;
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; }
    this.dirty = true;
    const run = async () => {
      while (this.dirty) {
        const snapshot = JSON.stringify(this.data.state);
        const targetVersion = Number(this.data.v);
        const expectedVersion = Number(this.persistedVersion);
        const result = await this.pool.query(
          `UPDATE restaurant_app_state SET version = $1, state_json = $2::jsonb, updated_at = NOW() WHERE id = 1 AND version = $3`,
          [targetVersion, snapshot, expectedVersion]
        );
        if (result.rowCount !== 1) {
          // Another app instance committed first. Discard this stale in-memory snapshot,
          // reload the committed row and force the caller to retry against the new version.
          const latest = await this.pool.query('SELECT version, state_json FROM restaurant_app_state WHERE id = 1');
          const row = latest.rows && latest.rows[0];
          if (row && row.state_json && typeof row.state_json === 'object') {
            const actual = Number(row.version) || 0;
            this.data = { v: actual, state: row.state_json };
            this.persistedVersion = actual;
            this.dirty = false;
            this.cachedJson = null;
            this.emit('bump', actual);
            const conflict = new Error(`Xung đột phiên bản PostgreSQL: dữ liệu mới nhất là v${actual}; thay đổi cục bộ chưa được ghi và đã được loại bỏ để tránh ghi đè.`);
            conflict.code = 'PERSISTENCE_CONFLICT';
            conflict.currentVersion = actual;
            throw conflict;
          }
          throw new Error('Không thể tải lại dữ liệu sau xung đột PostgreSQL.');
        }
        this.persistedVersion = targetVersion;
        this.dirty = Number(this.data.v) !== targetVersion;
      }
    };
    this.persistQueue = this.persistQueue.catch(() => {}).then(run);
    return this.persistQueue;
  }

  get v() {
    return this.data.v;
  }

  set v(val) {
    this.data.v = val;
    this.cachedJson = null;
  }

  get state() {
    return this.data.state;
  }

  set state(val) {
    this.data.state = val;
    this.cachedJson = null;
  }

  // Validate candidate state structure to prevent data loss
  validateState(candidate) {
    if (!candidate || typeof candidate !== 'object') {
      return { valid: false, reason: 'Dữ liệu state phải là một đối tượng JSON.' };
    }
    const unsafeImageField = findUnsafeImageField(candidate);
    if (unsafeImageField) {
      return { valid: false, reason: `URL hình ảnh không hợp lệ tại ${unsafeImageField}. Chỉ cho phép HTTP(S), ảnh PNG/JPG/WEBP dạng base64 hoặc đường dẫn nội bộ.` };
    }
    // If database already had tables/menu, ensure incoming state doesn't wipe them to null/empty without purpose
    if (this.data.state && this.data.state.menu && Array.isArray(this.data.state.menu)) {
      if (candidate.menu !== undefined && !Array.isArray(candidate.menu)) {
        return { valid: false, reason: 'Danh sách thực đơn (menu) không hợp lệ.' };
      }
    }
    return { valid: true };
  }

  // Debounced, async atomic write
  scheduleSave() {
    this.cachedJson = null;
    if (this.usePostgres) {
      this.dirty = true;
      if (this.saveTimer) clearTimeout(this.saveTimer);
      this.saveTimer = setTimeout(() => {
        this.saveTimer = null;
        this.persistPostgres().catch(err => logger.error('Không thể lưu PostgreSQL:', err.message));
      }, 20);
      return;
    }
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.executeSave();
    }, 50);
  }

  async executeSave() {
    if (this.isWriting) {
      this.hasPendingWrite = true;
      return;
    }

    this.isWriting = true;
    this.hasPendingWrite = false;

    try {
      const jsonStr = JSON.stringify(this.data);
      this.cachedJson = jsonStr;
      await fsp.writeFile(this.tmpFile, jsonStr, 'utf8');
      await fsp.rename(this.tmpFile, this.dataFile);
    } catch (err) {
      logger.error('Lỗi khi ghi tệp dữ liệu:', err.message);
    } finally {
      this.isWriting = false;
      if (this.hasPendingWrite) {
        this.executeSave();
      } else if (this.resolveWrite) {
        const res = this.resolveWrite;
        this.resolveWrite = null;
        this.writePromise = null;
        res();
      }
    }
  }

  // Bump version, schedule atomic save, emit event
  bump() {
    this.data.v++;
    this.cachedJson = null;
    this.scheduleSave();
    this.emit('bump', this.data.v);
    return this.data.v;
  }

  // Compact database: archive old paid orders and trim excessive logs
  async compact(daysToKeep = 30) {
    if (!this.data || !this.data.state) return { success: false, reason: 'No state' };

    const state = this.data.state;
    const now = Date.now();
    const cutoffTime = now - (daysToKeep * 24 * 60 * 60 * 1000);

    const originalOrdersCount = Array.isArray(state.orders) ? state.orders.length : 0;
    const originalLogsCount = Array.isArray(state.log) ? state.log.length : 0;

    const toKeepOrders = [];
    const archivedOrders = [];

    if (Array.isArray(state.orders)) {
      for (const order of state.orders) {
        // Keep active / unpaid orders, and paid orders within retention window
        if (order.pay !== 'paid' || (order.t && order.t > cutoffTime)) {
          toKeepOrders.push(order);
        } else {
          archivedOrders.push(order);
        }
      }
    }

    // Save archived orders to backups/archive_orders.json
    if (archivedOrders.length > 0) {
      try {
        const archiveFile = path.join(config.BACKUP_DIR, 'archive_orders.json');
        let existingArchive = [];
        if (fs.existsSync(archiveFile)) {
          existingArchive = JSON.parse(await fsp.readFile(archiveFile, 'utf8'));
        }
        existingArchive.push(...archivedOrders);
        await fsp.writeFile(archiveFile, JSON.stringify(existingArchive, null, 2), 'utf8');
        logger.info(`Đã lưu trữ ${archivedOrders.length} đơn hàng cũ vào archive_orders.json`);
      } catch (err) {
        logger.warn('Lỗi khi lưu tệp lưu trữ đơn hàng:', err.message);
      }
    }

    state.orders = toKeepOrders;

    // Trim logs: retain only the latest 2000 logs
    let trimmedLogs = 0;
    if (Array.isArray(state.log) && state.log.length > 2000) {
      trimmedLogs = state.log.length - 2000;
      state.log = state.log.slice(-2000);
    }

    this.bump();
    await this.flush();

    let newSize = 0;
    try {
      newSize = this.usePostgres ? Buffer.byteLength(JSON.stringify(this.data)) : fs.statSync(this.dataFile).size;
    } catch (_) {}

    return {
      success: true,
      removedOrders: archivedOrders.length,
      remainingOrders: state.orders.length,
      removedLogs: trimmedLogs,
      newSizeKb: Math.round(newSize / 1024)
    };
  }

  // Flush writes synchronously/asynchronously on shutdown
  async flush() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (this.usePostgres) {
      if (this.dirty) await this.persistPostgres();
      await this.persistQueue;
      return;
    }
    try {
      const jsonStr = JSON.stringify(this.data);
      this.cachedJson = jsonStr;
      fs.writeFileSync(this.tmpFile, jsonStr, 'utf8');
      fs.renameSync(this.tmpFile, this.dataFile);
      logger.info('Đã lưu dữ liệu vào đĩa hoàn tất.');
    } catch (err) {
      logger.error('Lỗi khi lưu dữ liệu trước khi thoát:', err.message);
    }
  }
}

module.exports = new Database();
