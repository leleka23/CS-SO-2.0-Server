'use strict';

const fs = require('fs');
const path = require('path');
const {
  ensureDir,
  readText,
  writeTextAtomic,
  tailLines,
  formatBytes,
  timestampForFile,
  sleep,
  clampInt,
} = require('./utils');
const cfgTools = require('./cfg');
const { RconClient } = require('./rcon');
const win = require('./win');

const ROOT = path.resolve(__dirname, '..', '..');
const GAME_DIR = path.join(ROOT, 'csso');
const CFG_DIR = path.join(GAME_DIR, 'cfg');
const CUSTOM_DIR = path.join(GAME_DIR, 'custom');
const MAPS_DIR = path.join(GAME_DIR, 'maps');
const DATA_DIR = path.resolve(__dirname, '..', 'data');
const DISABLED_DIR = path.join(DATA_DIR, 'disabled');
const TRASH_DIR = path.join(DATA_DIR, 'trash');
const TMP_DIR = path.join(DATA_DIR, 'tmp');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const PANEL_LOG = path.join(DATA_DIR, 'panel.log');

const DEDICATED_EXES = ['cssods_win64.exe', 'cssods_win32.exe'];
const PANEL_VERSION = '1.0.0';
const MAX_UPLOAD = 3 * 1024 * 1024 * 1024;

const GAME_MODES = [
  {
    id: 'classic',
    label: 'Classic',
    typeIndex: 0,
    modes: [
      { id: 'casual', label: 'Casual', modeIndex: 0, maxPlayers: 20 },
      { id: 'competitive', label: 'Competitive', modeIndex: 1, maxPlayers: 10 },
      { id: 'competitive2v2', label: 'Competitive 2v2', modeIndex: 2, maxPlayers: 4 },
    ],
  },
  {
    id: 'gungame',
    label: 'Gun Game',
    typeIndex: 1,
    modes: [
      { id: 'armsrace', label: 'Arms Race', modeIndex: 0, maxPlayers: 10 },
      { id: 'demolition', label: 'Demolition', modeIndex: 1, maxPlayers: 10 },
      { id: 'deathmatch', label: 'Deathmatch', modeIndex: 2, maxPlayers: 16 },
    ],
  },
  {
    id: 'training',
    label: 'Training',
    typeIndex: 2,
    modes: [{ id: 'training', label: 'Training', modeIndex: 0, maxPlayers: 1 }],
  },
  {
    id: 'custom',
    label: 'Custom',
    typeIndex: 3,
    modes: [{ id: 'custom', label: 'Custom', modeIndex: 0, maxPlayers: 20 }],
  },
];

function fail(message, status = 400, code) {
  const err = new Error(message);
  err.statusCode = status;
  if (code) err.code = code;
  return err;
}

function findGameMode(typeId, modeId) {
  const type = GAME_MODES.find((t) => t.id === typeId);
  if (!type) return null;
  const mode = type.modes.find((m) => m.id === modeId);
  if (!mode) return null;
  return { type, mode };
}

function sanitizeLogText(text) {
  return String(text)
    .replace(/\r/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .slice(0, 8000);
}

function stripQuotesForCommand(value) {
  return String(value).replace(/[\r\n"]/g, ' ').trim();
}

function splitArgs(str) {
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(String(str || '')))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

function parseStatusText(text) {
  const info = {
    hostname: '',
    map: '',
    players: 0,
    maxplayers: 0,
    bots: 0,
    version: '',
    secure: null,
    playerList: [],
  };
  const lines = String(text || '').split(/\r\n|\n|\r/);
  for (const raw of lines) {
    const line = raw.trimEnd();
    let m;
    if ((m = line.match(/^hostname\s*:\s*(.*)$/i))) info.hostname = m[1].trim();
    else if ((m = line.match(/^version\s*:\s*(.*)$/i))) info.version = m[1].trim();
    else if ((m = line.match(/^map\s*:\s*(.+?)(?:\s+at\s*:|\s*$)/i))) info.map = m[1].trim();
    else if ((m = line.match(/^players\s*:\s*(.*)$/i))) {
      const rest = m[1];
      // "players : 3 (16 max)" or
      // "players : 2 humans, 1 bots (16/0 max) (not hibernating)"
      const p = rest.match(/^(\d+)(?:\s+humans?)?(?:\s*,\s*(\d+)\s+bots?)?\s*\(\s*(\d+)(?:\s*\/\s*\d+)?\s*max\s*\)/i);
      if (p) {
        info.players = Number.parseInt(p[1], 10) + (p[2] ? Number.parseInt(p[2], 10) : 0);
        info.bots = p[2] ? Number.parseInt(p[2], 10) : 0;
        info.maxplayers = Number.parseInt(p[3], 10);
      } else if ((m = rest.match(/^(\d+)\s*\(\s*(\d+)\s*max\s*\)/i))) {
        info.players = Number.parseInt(m[1], 10);
        info.maxplayers = Number.parseInt(m[2], 10);
      }
    } else if ((m = line.match(/^secure\s*:\s*(.*)$/i))) {
      info.secure = m[1].trim();
    } else if (/^\s*#/.test(line) && !/^\s*#\s*userid\b/i.test(line)) {
      const p = line.match(/^\s*#\s*(\d+)\s+(.*)$/);
      if (!p) continue;
      const userId = Number.parseInt(p[1], 10);
      const rest = p[2];
      let name;
      let tail;
      if (rest.startsWith('"')) {
        const end = rest.indexOf('"', 1);
        if (end < 0) continue;
        name = rest.slice(1, end);
        tail = rest.slice(end + 1).trim();
      } else {
        const sp = rest.search(/\s/);
        if (sp < 0) continue;
        name = rest.slice(0, sp);
        tail = rest.slice(sp + 1).trim();
      }
      const fields = tail.split(/\s+/).filter(Boolean);
      if (fields.length < 5) continue;
      // uniqueid connected ping loss state [rate] [address]
      info.playerList.push({
        userId,
        name,
        uniqueId: fields[0],
        connected: fields[1],
        ping: Number.parseInt(fields[2], 10) || 0,
        loss: Number.parseInt(fields[3], 10) || 0,
        state: fields[4],
        rate: fields[5] && /^\d+$/.test(fields[5]) ? Number.parseInt(fields[5], 10) : 0,
        address: fields[6] || '',
      });
    }
  }
  if (!info.players && info.playerList.length) info.players = info.playerList.length;
  return info;
}

function validateEntryName(name) {
  if (typeof name !== 'string' || !name) throw fail('Некорректное имя');
  if (name === '.' || name === '..' || name.includes('/') || name.includes('\\') || name.includes('\0')) {
    throw fail('Некорректное имя');
  }
  if (path.basename(name) !== name) throw fail('Некорректное имя');
  return name;
}

function validateCfgName(name) {
  validateEntryName(name);
  if (!/\.(cfg|txt|scr)$/i.test(name)) throw fail('Можно редактировать только .cfg, .txt и .scr файлы');
  return name;
}

class ServerManager {
  constructor(store) {
    this.store = store;
    this.root = ROOT;
    this.gameDir = GAME_DIR;
    this.cfgDir = CFG_DIR;
    this.customDir = CUSTOM_DIR;
    this.mapsDir = MAPS_DIR;
    this.dataDir = DATA_DIR;
    this.disabledDir = DISABLED_DIR;
    this.trashDir = TRASH_DIR;
    this.tmpDir = TMP_DIR;
    this.backupDir = BACKUP_DIR;
    this.maxUpload = MAX_UPLOAD;
    this.startedAtPanel = Date.now();

    this.logId = 0;
    this.logRing = [];
    this.logSubscribers = new Set();
    this.tail = { path: null, offset: 0, partial: '' };
    this.tailTimer = null;

    this.rcon = null;
    this.rconKey = null;
    this.lastStatus = null;
    this.lastRconStatus = null;
    this.statusCache = { at: 0, value: null };
    this.sizeCache = new Map();

    ensureDir(DATA_DIR);
    ensureDir(DISABLED_DIR);
    ensureDir(TRASH_DIR);
    ensureDir(TMP_DIR);
    ensureDir(BACKUP_DIR);
    ensureDir(CUSTOM_DIR);
  }

  async init() {
    await this.ensureServerCfg();
    this._syncRconPasswordFromCfg();
    this._loadInitialLog();
    this.tailTimer = setInterval(() => this._tickLog(), 700);
    this.tailTimer.unref?.();
    this.pushLog('panel', 'Панель управления CS:SO запущена');
  }

  shutdown() {
    if (this.tailTimer) clearInterval(this.tailTimer);
    this.tailTimer = null;
    this._resetRcon();
    this.logSubscribers.clear();
  }

  // --- logging ------------------------------------------------------------

  pushLog(src, text) {
    const parts = sanitizeLogText(text).split(/\r?\n/);
    for (const part of parts) {
      if (part === '' && parts.length > 1) continue;
      const entry = { id: ++this.logId, t: Date.now(), src, text: part };
      this.logRing.push(entry);
      if (this.logRing.length > 2500) this.logRing.splice(0, this.logRing.length - 2500);
      for (const fn of this.logSubscribers) {
        try { fn(entry); } catch { /* ignore */ }
      }
    }
    this._writePanelLog(src, text);
  }

  _writePanelLog(src, text) {
    try {
      if (fs.existsSync(PANEL_LOG) && fs.statSync(PANEL_LOG).size > 2 * 1024 * 1024) {
        fs.renameSync(PANEL_LOG, `${PANEL_LOG}.1`);
      }
      fs.appendFileSync(
        PANEL_LOG,
        `${new Date().toISOString()} [${src}] ${sanitizeLogText(text)}\n`,
        'utf8'
      );
    } catch {
      // ignore panel log failures
    }
  }

  subscribeLogs(fn) {
    this.logSubscribers.add(fn);
    return () => this.logSubscribers.delete(fn);
  }

  getLogs(afterId = 0, limit = 300) {
    const n = Math.min(2000, Math.max(1, Number.parseInt(limit, 10) || 300));
    let lines;
    if (afterId > 0) {
      lines = this.logRing.filter((e) => e.id > afterId).slice(-n);
    } else {
      lines = this.logRing.slice(-n);
    }
    return { lines, lastId: this.logId };
  }

  _pickLogFile() {
    const candidates = [
      path.join(GAME_DIR, 'qconsole.log'),
      path.join(GAME_DIR, 'console.log'),
      path.join(ROOT, 'qconsole.log'),
      path.join(ROOT, 'console.log'),
    ];
    for (const p of candidates) {
      try { if (fs.existsSync(p)) return p; } catch { /* ignore */ }
    }
    return null;
  }

  _loadInitialLog() {
    const file = this._pickLogFile();
    if (!file) return;
    const { lines, size } = tailLines(file, 400, 768 * 1024);
    this.tail = { path: file, offset: size, partial: '' };
    if (lines.length) {
      this.pushLog('panel', '— загружена история консоли сервера —');
      for (const line of lines) {
        if (line.trim() === '') continue;
        const entry = { id: ++this.logId, t: Date.now(), src: 'server', text: sanitizeLogText(line) };
        this.logRing.push(entry);
        if (this.logRing.length > 2500) this.logRing.shift();
      }
    }
  }

  _tickLog() {
    const file = this._pickLogFile();
    if (!file) return;
    let stat;
    try { stat = fs.statSync(file); } catch { return; }
    if (!stat.isFile()) return;

    if (this.tail.path !== file) {
      this.tail = { path: file, offset: 0, partial: '' };
      this.pushLog('panel', `— подключён лог ${path.basename(file)} —`);
    }
    if (stat.size < this.tail.offset) {
      this.tail.offset = 0;
      this.tail.partial = '';
      this.pushLog('panel', '— лог сервера был очищен —');
    }
    if (stat.size === this.tail.offset) return;

    const length = Math.min(512 * 1024, stat.size - this.tail.offset);
    const buf = Buffer.alloc(length);
    let fd;
    try {
      fd = fs.openSync(file, 'r');
      fs.readSync(fd, buf, 0, length, this.tail.offset);
    } catch {
      return;
    } finally {
      if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* ignore */ } }
    }
    this.tail.offset += length;
    const text = this.tail.partial + buf.toString('utf8');
    const parts = text.split(/\r\n|\n|\r/);
    this.tail.partial = parts.pop() || '';
    if (this.tail.partial.length > 20000) {
      parts.push(this.tail.partial);
      this.tail.partial = '';
    }
    for (const line of parts) {
      if (line === '') continue;
      this.pushLog('server', line);
    }
  }

  // --- server.cfg ---------------------------------------------------------

  get serverCfgPath() {
    return path.join(CFG_DIR, 'server.cfg');
  }

  async ensureServerCfg() {
    try {
      if (fs.existsSync(this.serverCfgPath)) return { created: false };
      const opts = this.store.options;
      const content = cfgTools.defaultServerCfg(opts.rconPassword);
      writeTextAtomic(this.serverCfgPath, content);
      this.pushLog('panel', 'Создан cfg/server.cfg с базовыми настройками');
      return { created: true };
    } catch (err) {
      this.pushLog('panel', `Не удалось создать server.cfg: ${err.message}`);
      return { created: false, error: err.message };
    }
  }

  _syncRconPasswordFromCfg() {
    try {
      const parsed = cfgTools.parseCfg(readText(this.serverCfgPath, ''));
      const password = parsed.values.get('rcon_password');
      if (!password) return;
      if (!/^[\x21-\x7e]{4,64}$/.test(password)) {
        this.pushLog('panel', 'В server.cfg указан некорректный rcon_password — используется пароль панели');
        return;
      }
      if (password !== this.store.options.rconPassword) {
        this.store.setOptions({ rconPassword: password });
        this.pushLog('panel', 'Пароль RCON синхронизирован с cfg/server.cfg');
      }
    } catch {
      // ignore malformed server.cfg
    }
  }

  getServerConfig(file = 'server.cfg') {
    if (!cfgTools.allowedServerCfgFiles().includes(file)) throw fail('Недопустимый файл конфигурации');
    const full = path.join(CFG_DIR, file);
    const existsFile = fs.existsSync(full);
    const raw = existsFile ? readText(full, '') : '';
    const parsed = cfgTools.parseCfg(raw);
    const values = Object.fromEntries(parsed.values.entries());
    let stat = null;
    try { stat = fs.statSync(full); } catch { /* ignore */ }
    return {
      file,
      exists: existsFile,
      raw,
      values,
      path: `csso/cfg/${file}`,
      size: stat ? stat.size : 0,
      mtime: stat ? stat.mtimeMs : null,
      isOverride: file !== 'server.cfg',
      modeId: file === 'server.cfg' ? null : file.replace(/^gamemode_/, '').replace(/_server\.cfg$/, ''),
    };
  }

  async saveServerConfig(file, { changes, raw } = {}) {
    if (!cfgTools.allowedServerCfgFiles().includes(file)) throw fail('Недопустимый файл конфигурации');
    const full = path.join(CFG_DIR, file);
    let content;
    if (typeof raw === 'string') {
      content = raw;
    } else {
      const existsFile = fs.existsSync(full);
      let base = existsFile ? readText(full, '') : '';
      if (!existsFile) {
        if (file === 'server.cfg') base = cfgTools.defaultServerCfg(this.store.options.rconPassword);
        else {
          const modeId = file.replace(/^gamemode_/, '').replace(/_server\.cfg$/, '');
          base = [
            '// ============================================================',
            `//  Переопределения режима ${modeId} (CS:SO 2.0)`,
            '//  Этот файл выполняется после gamemode_' + modeId + '.cfg и переопределяет его.',
            '// ============================================================',
            '',
          ].join('\r\n');
        }
      }
      content = cfgTools.updateCfgText(base, changes || {});
    }
    await this._writeCfgText(file, content);
    return this.getServerConfig(file);
  }

  _backupCfg(name) {
    const full = path.join(CFG_DIR, name);
    if (!fs.existsSync(full)) return null;
    try {
      const safe = name.replace(/[^\w.\-[\]]/g, '_');
      const target = path.join(BACKUP_DIR, `${safe}.${timestampForFile()}.bak`);
      fs.copyFileSync(full, target);
      const prefix = `${safe}.`;
      const backups = fs.readdirSync(BACKUP_DIR)
        .filter((f) => f.startsWith(prefix) && f.endsWith('.bak'))
        .map((f) => ({ f, t: fs.statSync(path.join(BACKUP_DIR, f)).mtimeMs }))
        .sort((a, b) => b.t - a.t);
      for (const old of backups.slice(15)) {
        try { fs.unlinkSync(path.join(BACKUP_DIR, old.f)); } catch { /* ignore */ }
      }
      return target;
    } catch {
      return null;
    }
  }

  async _writeCfgText(name, content) {
    const full = path.join(CFG_DIR, name);
    this._backupCfg(name);
    writeTextAtomic(full, content);

    if (name === 'server.cfg') {
      const parsed = cfgTools.parseCfg(content);
      const newPassword = parsed.values.get('rcon_password');
      if (newPassword && newPassword !== this.store.options.rconPassword) {
        await this._applyRconPasswordChange(newPassword);
      }
    }
    return full;
  }

  async _writeCfgTextOnly(name, content) {
    const full = path.join(CFG_DIR, name);
    this._backupCfg(name);
    writeTextAtomic(full, content);
    return full;
  }

  async _applyRconPasswordChange(newPassword) {
    const oldPassword = this.store.options.rconPassword;
    if (!newPassword || newPassword === oldPassword) return { changed: false, liveApplied: false };
    let liveApplied = false;
    if (this.lastStatus?.running) {
      try {
        await this._getRcon().exec(`rcon_password "${stripQuotesForCommand(newPassword)}"`, { timeout: 2000 });
        liveApplied = true;
      } catch {
        liveApplied = false;
      }
    }
    this.store.setOptions({ rconPassword: newPassword });
    this._resetRcon();
    this.pushLog(
      'panel',
      liveApplied
        ? 'Пароль RCON изменён и применён на работающем сервере'
        : 'Пароль RCON изменён. Он применится после перезапуска сервера.'
    );
    return { changed: true, liveApplied };
  }

  // --- cfg files ----------------------------------------------------------

  listCfgFiles() {
    const files = [];
    let entries = [];
    try { entries = fs.readdirSync(CFG_DIR, { withFileTypes: true }); } catch { return files; }
    for (const ent of entries) {
      if (!ent.isFile()) continue;
      if (!/\.(cfg|txt|scr)$/i.test(ent.name)) continue;
      const full = path.join(CFG_DIR, ent.name);
      let stat;
      try { stat = fs.statSync(full); } catch { continue; }
      files.push({
        name: ent.name,
        size: stat.size,
        sizeText: formatBytes(stat.size),
        mtime: stat.mtimeMs,
        default: /_default\.(cfg|txt)$/i.test(ent.name),
      });
    }
    files.sort((a, b) => {
      if (a.name === 'server.cfg') return -1;
      if (b.name === 'server.cfg') return 1;
      return a.name.localeCompare(b.name, 'ru');
    });
    return files;
  }

  readCfgFile(name) {
    validateCfgName(name);
    const full = path.join(CFG_DIR, name);
    if (!fs.existsSync(full)) throw fail('Файл не найден', 404);
    const stat = fs.statSync(full);
    if (!stat.isFile()) throw fail('Это не файл', 400);
    if (stat.size > 5 * 1024 * 1024) throw fail('Файл слишком большой для редактора (макс. 5 МБ)', 413);
    return {
      name,
      content: readText(full, ''),
      size: stat.size,
      mtime: stat.mtimeMs,
      path: `csso/cfg/${name}`,
    };
  }

  async writeCfgFile(name, content) {
    validateCfgName(name);
    if (typeof content !== 'string') throw fail('Нет содержимого');
    if (content.length > 5 * 1024 * 1024) throw fail('Файл слишком большой (макс. 5 МБ)', 413);
    await this._writeCfgText(name, content);
    this.pushLog('panel', `Сохранён конфиг cfg/${name}`);
    return this.readCfgFile(name);
  }

  createCfgFile(name, from) {
    validateCfgName(name);
    validateCfgName(from);
    const target = path.join(CFG_DIR, name);
    const source = path.join(CFG_DIR, from);
    if (fs.existsSync(target)) throw fail('Файл уже существует', 409);
    if (!fs.existsSync(source)) throw fail('Файл-образец не найден', 404);
    const content = readText(source, '');
    writeTextAtomic(target, content);
    this.pushLog('panel', `Создан конфиг cfg/${name} из ${from}`);
    return this.readCfgFile(name);
  }

  // --- plugins ------------------------------------------------------------

  _cacheStats(key, compute) {
    const cached = this.sizeCache.get(key);
    if (cached && Date.now() - cached.at < 60000) return Promise.resolve(cached.value);
    return compute().then((value) => {
      this.sizeCache.set(key, { at: Date.now(), value });
      return value;
    });
  }

  async _folderStats(full) {
    return this._cacheStats(`dir:${full}`, async () => {
      let files = 0;
      let bytes = 0;
      const stack = [full];
      const limit = 50000;
      while (stack.length && files < limit) {
        const dir = stack.pop();
        let entries = [];
        try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { continue; }
        for (const ent of entries) {
          const p = path.join(dir, ent.name);
          if (ent.isSymbolicLink()) continue;
          if (ent.isDirectory()) stack.push(p);
          else if (ent.isFile()) {
            files++;
            try { bytes += (await fs.promises.stat(p)).size; } catch { /* ignore */ }
            if (files >= limit) break;
          }
        }
      }
      return { files, bytes };
    });
  }

  async _describeEntry(full, name, enabled) {
    let stat;
    try { stat = await fs.promises.stat(full); } catch { stat = null; }
    const isDir = stat ? stat.isDirectory() : !/\.vpk$/i.test(name);
    let bytes = stat ? stat.size : 0;
    let files = isDir ? 0 : 1;
    if (isDir) {
      const s = await this._folderStats(full);
      bytes = s.bytes;
      files = s.files;
    }
    return {
      name,
      enabled,
      type: isDir ? 'folder' : 'vpk',
      bytes,
      sizeText: formatBytes(bytes),
      files,
      mtime: stat ? stat.mtimeMs : null,
    };
  }

  async listPlugins() {
    const result = [];
    for (const [dir, enabled] of [
      [CUSTOM_DIR, true],
      [DISABLED_DIR, false],
    ]) {
      let entries = [];
      try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { continue; }
      const jobs = [];
      for (const ent of entries) {
        if (ent.name.startsWith('.')) continue;
        if (!enabled && ent.name === 'readme.txt') continue;
        if (ent.isDirectory() || (ent.isFile() && /\.vpk$/i.test(ent.name))) {
          jobs.push(this._describeEntry(path.join(dir, ent.name), ent.name, enabled));
        }
      }
      result.push(...(await Promise.all(jobs)));
    }
    result.sort((a, b) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      return a.name.localeCompare(b.name, 'ru');
    });
    return {
      plugins: result,
      customPath: CUSTOM_DIR,
      disabledPath: DISABLED_DIR,
      restartRequired: true,
    };
  }

  async togglePlugin(name, enabled) {
    validateEntryName(name);
    const from = enabled ? path.join(DISABLED_DIR, name) : path.join(CUSTOM_DIR, name);
    const to = enabled ? path.join(CUSTOM_DIR, name) : path.join(DISABLED_DIR, name);
    if (!fs.existsSync(from)) throw fail('Плагин не найден', 404);
    if (fs.existsSync(to)) throw fail('В целевой папке уже есть объект с таким именем', 409);
    await fs.promises.rename(from, to).catch(async (err) => {
      if (err.code !== 'EXDEV') throw err;
      await fs.promises.cp(from, to, { recursive: true });
      await fs.promises.rm(from, { recursive: true, force: true });
    });
    this.sizeCache.clear();
    this.pushLog('panel', `${enabled ? 'Включён' : 'Отключён'} плагин: ${name} (нужен перезапуск сервера)`);
    return this.listPlugins();
  }

  async removePlugin(name, enabled) {
    validateEntryName(name);
    const from = enabled ? path.join(CUSTOM_DIR, name) : path.join(DISABLED_DIR, name);
    if (!fs.existsSync(from)) throw fail('Плагин не найден', 404);
    const to = path.join(TRASH_DIR, `${name}.${timestampForFile()}`);
    await fs.promises.rename(from, to).catch(async (err) => {
      if (err.code !== 'EXDEV') throw err;
      await fs.promises.cp(from, to, { recursive: true });
      await fs.promises.rm(from, { recursive: true, force: true });
    });
    this.sizeCache.clear();
    this.pushLog('panel', `Плагин перемещён в корзину панели: ${name}`);
    return this.listPlugins();
  }

  async installUpload(tmpFile, originalName) {
    const name = validateEntryName(path.basename(String(originalName || '')));
    if (!name || name.startsWith('.')) throw fail('Некорректное имя файла');
    const ext = path.extname(name).toLowerCase();
    if (ext === '.vpk') {
      const target = path.join(CUSTOM_DIR, name);
      if (fs.existsSync(target)) throw fail('Такой VPK уже существует', 409);
      await fs.promises.rename(tmpFile, target).catch(async (err) => {
        if (err.code !== 'EXDEV') throw err;
        await fs.promises.copyFile(tmpFile, target);
        await fs.promises.unlink(tmpFile);
      });
      this.sizeCache.clear();
      this.pushLog('panel', `Загружен VPK-плагин: ${name} (нужен перезапуск сервера)`);
      return { installed: [name], type: 'vpk' };
    }

    if (ext !== '.zip') throw fail('Поддерживаются только .zip и .vpk файлы');

    const base = path.basename(name, ext);
    const tmpDir = path.join(TMP_DIR, `install-${Date.now()}`);
    ensureDir(tmpDir);
    try {
      await win.extractZip(tmpFile, tmpDir);
      let entries = await fs.promises.readdir(tmpDir, { withFileTypes: true });
      // Ignore macOS metadata and empty __MACOSX folders.
      entries = entries.filter((e) => e.name !== '__MACOSX' && e.name !== '.DS_Store');
      if (entries.length === 1 && entries[0].isDirectory()) {
        const top = entries[0].name;
        const target = path.join(CUSTOM_DIR, top);
        if (fs.existsSync(target)) throw fail(`Папка ${top} уже существует в custom`, 409);
        await fs.promises.rename(path.join(tmpDir, top), target);
        this.sizeCache.clear();
        this.pushLog('panel', `Установлен плагин из ZIP: ${top} (нужен перезапуск сервера)`);
        return { installed: [top], type: 'zip' };
      }
      const target = path.join(CUSTOM_DIR, base);
      if (fs.existsSync(target)) throw fail(`Папка ${base} уже существует в custom`, 409);
      ensureDir(target);
      for (const ent of entries) {
        const src = path.join(tmpDir, ent.name);
        const dst = path.join(target, ent.name);
        await fs.promises.rename(src, dst).catch(async (err) => {
          if (err.code !== 'EXDEV') throw err;
          await fs.promises.cp(src, dst, { recursive: true });
          await fs.promises.rm(src, { recursive: true, force: true });
        });
      }
      this.sizeCache.clear();
      this.pushLog('panel', `Установлен плагин из ZIP: ${base} (нужен перезапуск сервера)`);
      return { installed: [base], type: 'zip' };
    } finally {
      try { await fs.promises.unlink(tmpFile); } catch { /* ignore */ }
      try { await fs.promises.rm(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }

  // --- maps ---------------------------------------------------------------

  getMaps() {
    let entries = [];
    try { entries = fs.readdirSync(MAPS_DIR, { withFileTypes: true }); } catch { return []; }
    const maps = [];
    for (const ent of entries) {
      if (!ent.isFile() || !/\.bsp$/i.test(ent.name)) continue;
      const name = ent.name.replace(/\.bsp$/i, '');
      const full = path.join(MAPS_DIR, ent.name);
      let stat;
      try { stat = fs.statSync(full); } catch { continue; }
      let kind = 'other';
      if (/^de_/i.test(name)) kind = 'defuse';
      else if (/^cs_/i.test(name)) kind = 'hostage';
      else if (/^ar_/i.test(name)) kind = 'armsrace';
      maps.push({
        name,
        kind,
        csso: /_go$/i.test(name),
        legacy: /_old_go$/i.test(name),
        size: stat.size,
        mtime: stat.mtimeMs,
      });
    }
    maps.sort((a, b) => a.name.localeCompare(b.name));
    return maps;
  }

  hasMap(map) {
    return this.getMaps().some((m) => m.name === map);
  }

  // --- process / status ---------------------------------------------------

  _dedicatedNames() {
    return [...new Set([...DEDICATED_EXES, this.store.options.exe])];
  }

  _getRcon() {
    const opts = this.store.options;
    const key = `${opts.serverPort}:${opts.rconPassword}`;
    if (!this.rcon || this.rconKey !== key) {
      this._resetRcon();
      this.rcon = new RconClient({
        host: '127.0.0.1',
        port: opts.serverPort,
        password: opts.rconPassword,
        timeout: 3000,
        quiet: 200,
      });
      this.rconKey = key;
    }
    return this.rcon;
  }

  _resetRcon() {
    if (this.rcon) { try { this.rcon.close(); } catch { /* ignore */ } }
    this.rcon = null;
    this.rconKey = null;
    this.lastRconStatus = null;
  }

  async getRconStatus(force = false) {
    if (!force && this.lastRconStatus && Date.now() - this.lastRconStatus.at < 2500) {
      return this.lastRconStatus.value;
    }
    let value;
    try {
      const response = await this._getRcon().exec('status', { timeout: 2500 });
      const parsed = parseStatusText(response);
      value = { online: true, ...parsed, error: null };
    } catch (err) {
      value = {
        online: false,
        hostname: '',
        map: '',
        players: 0,
        maxplayers: 0,
        playerList: [],
        error: err.message,
        code: err.code || 'RCON_ERROR',
      };
    }
    this.lastRconStatus = { at: Date.now(), value };
    return value;
  }

  async getStatus(force = false) {
    if (!force && this.statusCache.value && Date.now() - this.statusCache.at < 700) {
      return this.statusCache.value;
    }
    const opts = this.store.options;
    const processes = await win.listProcesses();
    const dedicated = win.filterProcesses(processes, this._dedicatedNames());
    const running = dedicated.length > 0;

    let startedAt = null;
    if (running) {
      startedAt = this.store.state.lastStart || null;
      if (!startedAt) {
        startedAt = await win.getProcessStartTime(dedicated[0].pid);
        if (startedAt) this.store.setState({ lastStart: startedAt });
      }
    } else if (this.store.state.lastStart) {
      this.store.setState({ lastStart: null });
    }

    let portListening = false;
    if (running) {
      const listeners = await win.getUdpListeners();
      const pids = listeners.get(Number(opts.serverPort));
      portListening = Boolean(pids && dedicated.some((p) => pids.has(p.pid)));
    }

    const steam = await win.getSteamInfo(processes);
    let rcon = null;
    if (running) rcon = await this.getRconStatus(force);

    const status = {
      running,
      processes: dedicated.map((p) => ({ name: p.name, pid: p.pid, memory: p.memory })),
      startedAt,
      uptimeMs: startedAt ? Math.max(0, Date.now() - startedAt) : 0,
      portListening,
      rcon,
      steam,
      options: opts,
      serverCfgExists: fs.existsSync(this.serverCfgPath),
      logFile: this.tail.path ? path.relative(ROOT, this.tail.path) : null,
      warnings: [],
      panel: {
        version: PANEL_VERSION,
        node: process.version,
        startedAt: this.startedAtPanel,
        bind: this.store.config.bind,
        port: this.store.config.port,
      },
      map: rcon?.online && rcon.map ? rcon.map : opts.map,
      hostname: rcon?.online && rcon.hostname ? rcon.hostname : '',
    };

    if (!steam.running) {
      status.warnings.push({
        severity: 'warn',
        code: 'steam',
        text: 'Steam не запущен. Для запуска CS:SO обычно требуется работающий Steam.',
        action: steam.installed ? 'start-steam' : null,
      });
    }
    if (this.store.isDefaultPassword()) {
      status.warnings.push({
        severity: 'warn',
        code: 'default-password',
        text: 'Используется стандартный пароль панели (admin). Смените его в разделе «Панель».',
        action: 'open-panel-settings',
      });
    }
    const bind = String(this.store.config.bind || '127.0.0.1');
    if (!['127.0.0.1', '::1', 'localhost'].includes(bind)) {
      status.warnings.push({
        severity: 'warn',
        code: 'bind',
        text: `Панель доступна по сети (${bind}:${this.store.config.port}). Убедитесь, что пароль изменён и доступ ограничен файрволом.`,
        action: 'open-panel-settings',
      });
    }
    if (running && !portListening && status.uptimeMs > 15000 && !(rcon && rcon.online)) {
      status.warnings.push({
        severity: 'error',
        code: 'not-listening',
        text: `Сервер запущен, но UDP-порт ${opts.serverPort} не слушается. Возможно, он завис или ожидает Steam.`,
        action: null,
      });
    }
    if (running && rcon && !rcon.online && portListening) {
      status.warnings.push({
        severity: 'warn',
        code: 'rcon',
        text: `RCON недоступен: ${rcon.error || 'нет ответа'}.`,
        action: null,
      });
    }
    if (!status.serverCfgExists) {
      status.warnings.push({
        severity: 'info',
        code: 'no-cfg',
        text: 'server.cfg не найден — он будет создан автоматически при запуске.',
        action: null,
      });
    }

    this.lastStatus = status;
    this.statusCache = { at: Date.now(), value: status };
    return status;
  }

  _buildArgs() {
    const opts = this.store.options;
    const gm = findGameMode(opts.gameType, opts.gameMode) || findGameMode('classic', 'casual');
    const args = ['-game', 'csso'];
    if (opts.insecure) args.push('-insecure');
    args.push('-port', String(opts.serverPort));
    args.push('-condebug');
    if (opts.tickrate) args.push('-tickrate', String(opts.tickrate));
    if (opts.extraArgs) args.push(...splitArgs(opts.extraArgs));
    args.push('+game_type', String(gm.type.typeIndex));
    args.push('+game_mode', String(gm.mode.modeIndex));
    args.push('+maxplayers', String(opts.maxplayers));
    args.push('+rcon_password', String(opts.rconPassword));
    args.push('+map', String(opts.map));
    return args;
  }

  getLaunchPreview() {
    const exe = this.store.options.exe;
    return [exe, ...this._buildArgs()].join(' ');
  }

  async start() {
    const opts = this.store.options;
    const current = await win.listProcesses();
    const already = win.filterProcesses(current, this._dedicatedNames());
    if (already.length) {
      throw fail(`Сервер уже запущен (PID ${already.map((p) => p.pid).join(', ')})`, 409);
    }
    if (!DEDICATED_EXES.includes(opts.exe)) throw fail('Недопустимый файл сервера');
    const exePath = path.join(ROOT, opts.exe);
    if (!fs.existsSync(exePath)) throw fail(`Не найден ${opts.exe} в папке сервера`, 500);
    if (!this.hasMap(opts.map)) throw fail(`Карта ${opts.map} не найдена в csso/maps`);
    if (!(opts.serverPort >= 1 && opts.serverPort <= 65535)) throw fail('Некорректный порт сервера');
    if (!(opts.maxplayers >= 1 && opts.maxplayers <= 64)) throw fail('Некорректное число игроков');

    await this.ensureServerCfg();
    const args = this._buildArgs();
    this.pushLog('panel', `Запуск сервера: ${opts.exe} ${args.join(' ')}`);
    const spawnedPid = win.launchDetached(exePath, args, ROOT);
    this.pushLog('panel', `Процесс запущен (launcher PID ${spawnedPid}), ждём инициализации...`);

    const found = await win.waitForProcess(this._dedicatedNames(), 12000, 450);
    this._resetRcon();
    this.statusCache = { at: 0, value: null };
    if (found.length) {
      this.store.setState({ lastStart: Date.now() });
      this.pushLog('panel', `Сервер обнаружен: PID ${found.map((p) => p.pid).join(', ')}`);
      return { ok: true, detected: true, processes: found, command: this.getLaunchPreview() };
    }
    this.pushLog('panel', 'Процесс сервера не обнаружен через 12 секунд. Проверьте Steam и консоль.');
    return { ok: true, detected: false, processes: [], command: this.getLaunchPreview() };
  }

  async stop() {
    const processes = await win.listProcesses();
    const dedicated = win.filterProcesses(processes, this._dedicatedNames());
    if (!dedicated.length) {
      this.store.setState({ lastStart: null });
      this._resetRcon();
      return { ok: true, stopped: true, alreadyStopped: true };
    }

    this.pushLog('panel', 'Остановка сервера...');
    let shouldQuit = Boolean(this.lastStatus?.rcon?.online);
    if (!shouldQuit && !this.lastStatus) {
      // Panel may not have polled the status yet: check whether the server
      // is already listening before falling back to a forced kill.
      try {
        const listeners = await win.getUdpListeners();
        const pids = listeners.get(Number(this.store.options.serverPort));
        shouldQuit = Boolean(pids && dedicated.some((p) => pids.has(p.pid)));
      } catch {
        shouldQuit = false;
      }
    }
    if (shouldQuit) {
      try {
        await this._getRcon().exec('quit', { timeout: 2000 });
      } catch {
        // force kill below
      }
    }

    const deadline = Date.now() + 5000;
    let remaining = dedicated;
    while (Date.now() < deadline) {
      await sleep(450);
      const now = await win.listProcesses();
      remaining = win.filterProcesses(now, this._dedicatedNames());
      if (!remaining.length) break;
    }
    if (remaining.length) {
      this.pushLog('panel', `Принудительное завершение PID: ${remaining.map((p) => p.pid).join(', ')}`);
      await win.killPids(remaining.map((p) => p.pid));
      await sleep(800);
    }
    this.store.setState({ lastStart: null });
    this._resetRcon();
    this.statusCache = { at: 0, value: null };
    const after = win.filterProcesses(await win.listProcesses(), this._dedicatedNames());
    this.pushLog('panel', after.length ? 'Не удалось завершить все процессы сервера' : 'Сервер остановлен');
    if (after.length) throw fail('Не удалось остановить сервер (процессы всё ещё работают)', 500);
    return { ok: true, stopped: true };
  }

  async restart() {
    await this.stop();
    await sleep(900);
    return this.start();
  }

  async command(command) {
    if (!this.lastStatus?.running) {
      // refresh quickly in case panel hasn't polled yet
      const procs = win.filterProcesses(await win.listProcesses(), this._dedicatedNames());
      if (!procs.length) throw fail('Сервер не запущен', 409);
    }
    const cmd = String(command || '').replace(/[\r\n]+/g, ' ').trim();
    if (!cmd) throw fail('Пустая команда');
    if (cmd.length > 2000) throw fail('Команда слишком длинная');
    this.pushLog('cmd', `> ${cmd}`);
    const response = await this._getRcon().exec(cmd, { timeout: 6000 });
    this.lastRconStatus = null;
    this.statusCache = { at: 0, value: null };
    this.pushLog('rcon', response || '(пустой ответ)');
    return { response };
  }

  async say(message) {
    const text = stripQuotesForCommand(message).slice(0, 240);
    if (!text) throw fail('Пустое сообщение');
    const response = await this.command(`say "${text}"`);
    return response;
  }

  async changeMap(map) {
    if (!this.hasMap(map)) throw fail('Карта не найдена');
    const response = await this.command(`changelevel ${map}`);
    this.lastRconStatus = null;
    this.statusCache = { at: 0, value: null };
    return { ...response, map };
  }

  async kick(userId, reason = 'Kicked by admin') {
    const id = Number.parseInt(userId, 10);
    if (!Number.isFinite(id)) throw fail('Некорректный userid');
    const why = stripQuotesForCommand(reason).slice(0, 120) || 'Kicked by admin';
    return this.command(`kickid ${id} "${why}"`);
  }

  async ban(userId, minutes = 0, reason = 'Banned by admin') {
    const id = Number.parseInt(userId, 10);
    const mins = clampInt(minutes, 0, 525600, 0);
    if (!Number.isFinite(id)) throw fail('Некорректный userid');
    const why = stripQuotesForCommand(reason).slice(0, 120) || 'Banned by admin';
    return this.command(`banid ${mins} ${id} kick "${why}"`);
  }

  async execCfg(name) {
    if (!cfgTools.allowedServerCfgFiles().includes(name) && !/^[\w.-]+\.cfg$/i.test(name)) {
      throw fail('Недопустимый конфиг');
    }
    return this.command(`exec ${name}`);
  }

  // --- options ------------------------------------------------------------

  async updateOptions(partial) {
    const current = this.store.options;
    const next = { ...current, ...(partial || {}) };

    if (!DEDICATED_EXES.includes(next.exe)) throw fail('Недопустимый файл сервера');
    next.serverPort = clampInt(next.serverPort, 1, 65535, current.serverPort);
    next.maxplayers = clampInt(next.maxplayers, 1, 64, current.maxplayers);
    next.tickrate = clampInt(next.tickrate, 0, 1000, current.tickrate);
    if (!findGameMode(next.gameType, next.gameMode)) throw fail('Недопустимый режим игры');
    if (!this.hasMap(next.map)) throw fail('Карта не найдена');
    next.insecure = Boolean(next.insecure);
    next.extraArgs = String(next.extraArgs || '').slice(0, 500);
    if (!/^[\x21-\x7e]{4,64}$/.test(String(next.rconPassword || ''))) {
      throw fail('Пароль RCON: 4–64 символа, только латиница, цифры и знаки без пробелов');
    }

    const requiresRestart =
      next.exe !== current.exe ||
      next.serverPort !== current.serverPort ||
      next.map !== current.map ||
      next.maxplayers !== current.maxplayers ||
      next.gameType !== current.gameType ||
      next.gameMode !== current.gameMode ||
      next.tickrate !== current.tickrate ||
      next.insecure !== current.insecure ||
      next.extraArgs !== current.extraArgs;

    if (next.rconPassword !== current.rconPassword) {
      let liveApplied = false;
      if (this.lastStatus?.running) {
        try {
          await this._getRcon().exec(`rcon_password "${next.rconPassword}"`, { timeout: 2000 });
          liveApplied = true;
        } catch {
          liveApplied = false;
        }
      }
      // keep server.cfg in sync
      try {
        const full = this.serverCfgPath;
        if (fs.existsSync(full)) {
          const text = readText(full, '');
          const updated = cfgTools.updateCfgText(text, { rcon_password: next.rconPassword });
          await this._writeCfgTextOnly('server.cfg', updated);
        }
      } catch {
        // ignore
      }
      this.store.setOptions(next);
      this._resetRcon();
      this.pushLog(
        'panel',
        liveApplied
          ? 'Пароль RCON изменён и применён на работающем сервере'
          : 'Пароль RCON изменён. Он применится после перезапуска сервера.'
      );
    } else {
      this.store.setOptions(next);
    }

    this.statusCache = { at: 0, value: null };
    return { options: this.store.options, requiresRestart };
  }

  // --- system -------------------------------------------------------------

  getMeta() {
    return {
      panelVersion: PANEL_VERSION,
      node: process.version,
      options: this.store.options,
      maps: this.getMaps(),
      gameModes: GAME_MODES,
      dedicatedExes: DEDICATED_EXES,
      maxUpload: this.maxUpload,
      paths: {
        root: ROOT,
        game: GAME_DIR,
        cfg: CFG_DIR,
        custom: CUSTOM_DIR,
        data: DATA_DIR,
        backups: BACKUP_DIR,
        disabled: DISABLED_DIR,
      },
      launchPreview: this.getLaunchPreview(),
    };
  }

  async startSteam() {
    const processes = await win.listProcesses();
    const steam = await win.getSteamInfo(processes);
    if (steam.running) return { started: false, running: true };
    if (!steam.installed || !steam.path) throw fail('Steam не найден. Установите Steam или запустите его вручную.', 400);
    const pid = win.launchSteam(steam.path);
    this.pushLog('panel', `Запуск Steam (PID ${pid})`);
    return { started: true, running: true, pid };
  }

  openFolder(kind) {
    const allowed = {
      root: ROOT,
      game: GAME_DIR,
      cfg: CFG_DIR,
      custom: CUSTOM_DIR,
      data: DATA_DIR,
      backups: BACKUP_DIR,
      disabled: DISABLED_DIR,
    };
    const folder = allowed[kind];
    if (!folder) throw fail('Неизвестная папка');
    win.openFolder(folder);
    return { opened: true, path: folder };
  }

  getPanelInfo() {
    return {
      version: PANEL_VERSION,
      node: process.version,
      startedAt: this.startedAtPanel,
      bind: this.store.config.bind,
      port: this.store.config.port,
      defaultPassword: this.store.isDefaultPassword(),
      paths: {
        root: ROOT,
        game: GAME_DIR,
        cfg: CFG_DIR,
        custom: CUSTOM_DIR,
        data: DATA_DIR,
        backups: BACKUP_DIR,
        disabled: DISABLED_DIR,
      },
      logFile: this.tail.path,
    };
  }
}

module.exports = {
  ServerManager,
  ROOT,
  GAME_DIR,
  CFG_DIR,
  CUSTOM_DIR,
  MAPS_DIR,
  DATA_DIR,
  DISABLED_DIR,
  TRASH_DIR,
  TMP_DIR,
  BACKUP_DIR,
  GAME_MODES,
  DEDICATED_EXES,
  PANEL_VERSION,
  MAX_UPLOAD,
  parseStatusText,
  findGameMode,
  splitArgs,
};
