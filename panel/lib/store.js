'use strict';

const crypto = require('crypto');
const path = require('path');
const {
  ensureDir,
  readJson,
  writeJsonAtomic,
  randomId,
  randomPassword,
} = require('./utils');

const DATA_DIR = path.resolve(__dirname, '..', 'data');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const STATE_FILE = path.join(DATA_DIR, 'state.json');

const SESSION_TTL = 7 * 24 * 60 * 60 * 1000;

function defaultOptions() {
  return {
    exe: 'cssods_win64.exe',
    serverPort: 27015,
    map: 'de_dust2_go',
    maxplayers: 16,
    gameType: 'classic',
    gameMode: 'casual',
    tickrate: 66,
    insecure: true,
    extraArgs: '',
    rconPassword: randomPassword(12),
  };
}

function defaultConfig() {
  return {
    bind: '127.0.0.1',
    port: 28100,
    passwordHash: hashPassword('admin'),
    options: defaultOptions(),
  };
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function verifyPassword(password, stored) {
  try {
    const [scheme, saltHex, hashHex] = String(stored || '').split('$');
    if (scheme !== 'scrypt' || !saltHex || !hashHex) return false;
    const salt = Buffer.from(saltHex, 'hex');
    const expected = Buffer.from(hashHex, 'hex');
    const actual = crypto.scryptSync(String(password), salt, expected.length);
    return crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

class Store {
  constructor() {
    ensureDir(DATA_DIR);
    this.config = this._loadConfig();
    this.state = readJson(STATE_FILE, {}) || {};
    this.sessions = new Map();
    this._defaultPassword = null;
    this._defaultPasswordHash = null;
  }

  _loadConfig() {
    const base = defaultConfig();
    const loaded = readJson(CONFIG_FILE, null);
    if (!loaded || typeof loaded !== 'object') {
      const cfg = base;
      writeJsonAtomic(CONFIG_FILE, cfg);
      return cfg;
    }
    const merged = {
      ...base,
      ...loaded,
      options: { ...base.options, ...(loaded.options || {}) },
    };
    if (!merged.passwordHash) merged.passwordHash = base.passwordHash;
    if (!merged.options.rconPassword) merged.options.rconPassword = base.options.rconPassword;
    writeJsonAtomic(CONFIG_FILE, merged);
    return merged;
  }

  save() {
    writeJsonAtomic(CONFIG_FILE, this.config);
  }

  get options() {
    return this.config.options;
  }

  setOptions(partial) {
    this.config.options = { ...this.config.options, ...(partial || {}) };
    this.save();
    return this.config.options;
  }

  getState() {
    return this.state;
  }

  setState(partial) {
    this.state = { ...this.state, ...partial };
    writeJsonAtomic(STATE_FILE, this.state);
    return this.state;
  }

  // --- sessions -----------------------------------------------------------

  createSession() {
    const token = randomId(32);
    this.sessions.set(token, Date.now() + SESSION_TTL);
    return token;
  }

  checkSession(token) {
    if (!token) return false;
    const expires = this.sessions.get(token);
    if (!expires) return false;
    if (expires < Date.now()) {
      this.sessions.delete(token);
      return false;
    }
    return true;
  }

  destroySession(token) {
    if (token) this.sessions.delete(token);
  }

  clearSessions() {
    this.sessions.clear();
  }

  // --- password -----------------------------------------------------------

  verify(password) {
    return verifyPassword(password, this.config.passwordHash);
  }

  isDefaultPassword() {
    if (this._defaultPasswordHash !== this.config.passwordHash) {
      this._defaultPasswordHash = this.config.passwordHash;
      this._defaultPassword = verifyPassword('admin', this.config.passwordHash);
    }
    return this._defaultPassword;
  }

  changePassword(current, next) {
    if (!this.verify(current)) {
      const err = new Error('Текущий пароль указан неверно');
      err.code = 'BAD_PASSWORD';
      throw err;
    }
    if (!next || String(next).length < 6) {
      const err = new Error('Новый пароль должен содержать минимум 6 символов');
      err.code = 'WEAK_PASSWORD';
      throw err;
    }
    if (String(next).length > 200) {
      const err = new Error('Новый пароль слишком длинный (максимум 200 символов)');
      err.code = 'WEAK_PASSWORD';
      throw err;
    }
    this.config.passwordHash = hashPassword(next);
    this.save();
    this.clearSessions();
    return true;
  }
}

module.exports = {
  Store,
  DATA_DIR,
  CONFIG_FILE,
  STATE_FILE,
  hashPassword,
  verifyPassword,
  defaultOptions,
};
