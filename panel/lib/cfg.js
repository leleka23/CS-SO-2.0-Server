'use strict';

/**
 * Small, dependency-free helper for Source .cfg files.
 * Keeps comments and formatting as much as possible.
 */

const KEY_RE = /^[A-Za-z0-9_]+$/;

function isCommentLine(line) {
  const t = line.trimStart();
  return t.startsWith('//') || t.startsWith('#') || t === '';
}

/** Split value from a trailing // comment, respecting quotes. */
function splitValueAndComment(rest) {
  let quoted = false;
  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i];
    if (ch === '"' && rest[i - 1] !== '\\') quoted = !quoted;
    if (!quoted && ch === '/' && rest[i + 1] === '/') {
      // "http://..." unquoted is not a cvar value we care about; require a space before //
      if (i === 0 || /\s/.test(rest[i - 1])) {
        return { value: rest.slice(0, i).trimEnd(), comment: rest.slice(i).trimEnd() };
      }
    }
  }
  return { value: rest.trimEnd(), comment: '' };
}

function unquote(value) {
  let v = String(value).trim();
  if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) {
    v = v.slice(1, -1);
  }
  return v.replace(/\\"/g, '"');
}

/**
 * Parse cfg text into a Map (last value wins) and a list of entries.
 * Values are returned without surrounding quotes.
 */
function parseCfg(text) {
  const values = new Map();
  const entries = [];
  const lines = String(text || '').split(/\r\n|\n|\r/);
  lines.forEach((line, index) => {
    if (isCommentLine(line)) return;
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s+(.+)$/);
    if (!m) return;
    const key = m[1];
    const { value, comment } = splitValueAndComment(m[2]);
    if (!value) return;
    const clean = unquote(value);
    values.set(key, clean);
    entries.push({ key, value: clean, line: index + 1, comment });
  });
  return { values, entries };
}

/** Format a cfg value for writing. */
function formatValue(value) {
  if (typeof value === 'boolean') return value ? '1' : '0';
  if (value === null || value === undefined) return null;
  let v = String(value).replace(/[\r\n]+/g, ' ').trim();
  v = v.replace(/"/g, "'");
  if (v === '') return '""';
  if (/^[A-Za-z0-9_.:+\\/-]+$/.test(v)) return v;
  return `"${v}"`;
}

/**
 * Update/add cvars in cfg text.
 * @param {string} text
 * @param {Record<string, string|number|boolean>} changes
 */
function updateCfgText(text, changes) {
  let source = String(text || '');
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.replace(/\r\n/g, '\n').split('\n');

  const additions = [];
  let headerAdded = false;

  for (const [key, rawValue] of Object.entries(changes || {})) {
    if (!KEY_RE.test(key)) continue;
    const formatted = formatValue(rawValue);
    if (formatted === null) continue;

    let found = false;
    const keyLineRe = new RegExp(`^(\\s*)(${key})(\\s+)(.*)$`);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (isCommentLine(line)) continue;
      const m = line.match(keyLineRe);
      if (!m) continue;
      const rest = m[4];
      const { comment } = splitValueAndComment(rest);
      const tail = comment ? ` ${comment}` : '';
      lines[i] = `${m[1]}${m[2]}${m[3]}${formatted}${tail}`;
      found = true;
    }
    if (!found) additions.push(`${key} ${formatted}`);
  }

  if (additions.length) {
    // Remove trailing empty lines so the new block looks tidy.
    while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
    if (lines.length) lines.push('');
    if (!headerAdded) {
      lines.push('// ==== Параметры, добавленные панелью управления ====');
      headerAdded = true;
    }
    lines.push(...additions);
  }

  source = lines.join('\n');
  if (eol === '\r\n') source = source.replace(/\n/g, '\r\n');
  if (!source.endsWith(eol)) source += eol;
  return source;
}

function defaultServerCfg(rconPassword = '', hostname = 'Source Offensive Server') {
  const q = (s) => `"${String(s).replace(/"/g, "'")}"`;
  return [
    '// ============================================================',
    '//  Source Offensive (CS:SO 2.0) — server.cfg',
    '//  Файл создан панелью управления. Правьте его здесь или в панели.',
    '//',
    '//  Игровые правила режимов (mp_*, cash_* и т.д.) задаются в',
    '//  cfg/gamemode_<режим>_server.cfg — они выполняются при загрузке карты',
    '//  и переопределяют значения из этого файла.',
    '// ============================================================',
    '',
    '// --- Основное ---',
    `hostname ${q(hostname)}`,
    `rcon_password ${q(rconPassword)}`,
    'sv_password ""',
    'sv_lan 0',
    'sv_region 255',
    'sv_tags ""',
    '',
    '// --- Безопасность и загрузки ---',
    'sv_pure 0',
    'sv_cheats 0',
    'sv_allowdownload 1',
    'sv_allowupload 1',
    'sv_downloadurl ""',
    '',
    '// --- Сеть ---',
    'sv_minrate 0',
    'sv_maxrate 0',
    'sv_mincmdrate 10',
    'sv_maxcmdrate 66',
    'sv_minupdaterate 10',
    'sv_maxupdaterate 66',
    '',
    '// --- Боты ---',
    'bot_quota 0',
    'bot_difficulty 1',
    'bot_join_after_player 1',
    '',
    '// --- SourceTV ---',
    'tv_enable 0',
    '',
  ].join('\r\n');
}

function allowedServerCfgFiles() {
  return [
    'server.cfg',
    'gamemode_casual_server.cfg',
    'gamemode_competitive_server.cfg',
    'gamemode_competitive2v2_server.cfg',
    'gamemode_armsrace_server.cfg',
    'gamemode_demolition_server.cfg',
    'gamemode_deathmatch_server.cfg',
    'gamemode_training_server.cfg',
  ];
}

module.exports = {
  parseCfg,
  updateCfgText,
  formatValue,
  defaultServerCfg,
  allowedServerCfgFiles,
  splitValueAndComment,
};
