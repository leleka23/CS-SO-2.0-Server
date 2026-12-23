'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const { Store } = require('./lib/store');
const { ServerManager, TMP_DIR, MAX_UPLOAD } = require('./lib/manager');
const { ensureDir, randomId, sleep } = require('./lib/utils');

const PUBLIC_DIR = path.resolve(__dirname, 'public');
const SESSION_COOKIE = 'csso_panel_session';
const JSON_LIMIT = 2 * 1024 * 1024;

const store = new Store();
const manager = new ServerManager(store);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const loginAttempts = new Map();

function clientIp(req) {
  return req.socket.remoteAddress || 'unknown';
}

function loginBlocked(ip) {
  const a = loginAttempts.get(ip);
  if (!a) return false;
  if (Date.now() - a.first > 10 * 60 * 1000) {
    loginAttempts.delete(ip);
    return false;
  }
  return a.count >= 20;
}

function noteLoginFailure(ip) {
  const a = loginAttempts.get(ip);
  if (!a || Date.now() - a.first > 10 * 60 * 1000) {
    loginAttempts.set(ip, { count: 1, first: Date.now() });
  } else {
    a.count++;
  }
}

function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(value);
  }
  return out;
}

function getSessionToken(req) {
  return parseCookies(req)[SESSION_COOKIE] || null;
}

function isAuthenticated(req) {
  return store.checkSession(getSessionToken(req));
}

function sessionCookie(token, maxAge = 7 * 24 * 60 * 60) {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}`;
}

function sendJson(res, status, data) {
  if (res.writableEnded) return;
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function sendError(res, status, message, code) {
  sendJson(res, status, { ok: false, error: message, code: code || undefined });
}

function readJsonBody(req, limit = JSON_LIMIT) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('Слишком большой запрос'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Некорректный JSON'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function checkOrigin(req) {
  if (req.method === 'GET' || req.method === 'HEAD') return true;
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const u = new URL(origin);
    return u.host === req.headers.host;
  } catch {
    return false;
  }
}

function serveStatic(req, res, pathname) {
  let file = null;
  if (pathname === '/' || pathname === '/index.html') file = path.join(PUBLIC_DIR, 'index.html');
  else if (pathname === '/style.css') file = path.join(PUBLIC_DIR, 'css', 'style.css');
  else if (pathname === '/app.js') file = path.join(PUBLIC_DIR, 'js', 'app.js');
  else if (pathname === '/favicon.svg') file = path.join(PUBLIC_DIR, 'favicon.svg');
  if (!file) return false;
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Content-Length': data.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(data);
  });
  return true;
}

async function handleUpload(req, res, filename) {
  if (!filename) return sendError(res, 400, 'Не указано имя файла');
  const ext = path.extname(String(filename)).toLowerCase();
  if (!['.zip', '.vpk'].includes(ext)) {
    return sendError(res, 400, 'Поддерживаются только .zip и .vpk файлы');
  }
  const declared = Number(req.headers['content-length'] || 0);
  if (Number.isFinite(declared) && declared > MAX_UPLOAD) {
    return sendError(res, 413, 'Файл больше допустимого размера (3 ГБ)');
  }
  ensureDir(TMP_DIR);
  const tmp = path.join(TMP_DIR, `upload-${Date.now()}-${randomId(4)}${ext}`);
  const ws = fs.createWriteStream(tmp);
  let size = 0;
  let tooBig = false;

  try {
    await new Promise((resolve, reject) => {
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_UPLOAD) {
          tooBig = true;
          req.destroy();
        }
      });
      req.on('aborted', () => reject(new Error('Загрузка прервана')));
      req.on('error', reject);
      ws.on('error', reject);
      ws.on('finish', resolve);
      req.pipe(ws);
    });
    if (tooBig) {
      await fs.promises.unlink(tmp).catch(() => {});
      return sendError(res, 413, 'Файл больше допустимого размера (3 ГБ)');
    }
    if (!size) {
      await fs.promises.unlink(tmp).catch(() => {});
      return sendError(res, 400, 'Пустой файл');
    }
    const result = await manager.installUpload(tmp, filename);
    sendJson(res, 200, { ok: true, ...result });
  } catch (err) {
    await fs.promises.unlink(tmp).catch(() => {});
    sendError(res, err.statusCode || 500, err.message);
  }
}

async function handleApi(req, res, url) {
  const { pathname, searchParams } = url;
  const method = req.method || 'GET';

  if (pathname === '/api/session' && method === 'GET') {
    return sendJson(res, 200, {
      ok: true,
      authenticated: isAuthenticated(req),
      defaultPassword: store.isDefaultPassword(),
    });
  }

  if (pathname === '/api/login' && method === 'POST') {
    const ip = clientIp(req);
    if (loginBlocked(ip)) return sendError(res, 429, 'Слишком много попыток входа. Попробуйте позже.');
    let body;
    try {
      body = await readJsonBody(req, 64 * 1024);
    } catch (err) {
      return sendError(res, err.statusCode || 400, err.message);
    }
    if (!store.verify(body.password || '')) {
      noteLoginFailure(ip);
      await sleep(250);
      return sendError(res, 401, 'Неверный пароль');
    }
    loginAttempts.delete(ip);
    const token = store.createSession();
    res.setHeader('Set-Cookie', sessionCookie(token));
    return sendJson(res, 200, { ok: true, defaultPassword: store.isDefaultPassword() });
  }

  if (!isAuthenticated(req)) {
    return sendError(res, 401, 'Требуется авторизация');
  }

  if (pathname === '/api/logout' && method === 'POST') {
    store.destroySession(getSessionToken(req));
    res.setHeader('Set-Cookie', sessionCookie('', 0));
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/meta' && method === 'GET') {
    return sendJson(res, 200, { ok: true, ...manager.getMeta() });
  }

  if (pathname === '/api/status' && method === 'GET') {
    const force = searchParams.get('force') === '1';
    return sendJson(res, 200, { ok: true, status: await manager.getStatus(force) });
  }

  if (pathname === '/api/logs' && method === 'GET') {
    const after = Number.parseInt(searchParams.get('after') || '0', 10) || 0;
    const limit = Number.parseInt(searchParams.get('limit') || '300', 10) || 300;
    return sendJson(res, 200, { ok: true, ...manager.getLogs(after, limit) });
  }

  if (pathname === '/api/logs/download' && method === 'GET') {
    const { lines } = manager.getLogs(0, 2500);
    const text = lines
      .map((e) => `${new Date(e.t).toISOString()} [${e.src}] ${e.text}`)
      .join('\r\n');
    res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Disposition': 'attachment; filename="csso-console.log"',
      'Cache-Control': 'no-store',
    });
    return res.end(text + '\r\n');
  }

  if (pathname === '/api/events' && method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    res.write(': connected\n\n');
    const unsubscribe = manager.subscribeLogs((entry) => {
      try {
        res.write(`id: ${entry.id}\ndata: ${JSON.stringify(entry)}\n\n`);
      } catch {
        // ignore
      }
    });
    const heartbeat = setInterval(() => {
      try { res.write(': ping\n\n'); } catch { /* ignore */ }
    }, 20000);
    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
    return;
  }

  if (pathname === '/api/options' && method === 'GET') {
    return sendJson(res, 200, {
      ok: true,
      options: store.options,
      launchPreview: manager.getLaunchPreview(),
    });
  }

  if (pathname === '/api/options' && (method === 'POST' || method === 'PUT')) {
    const body = await readJsonBody(req);
    const result = await manager.updateOptions(body);
    return sendJson(res, 200, { ok: true, ...result, launchPreview: manager.getLaunchPreview() });
  }

  if (pathname === '/api/server/start' && method === 'POST') {
    return sendJson(res, 200, { ok: true, ...(await manager.start()) });
  }
  if (pathname === '/api/server/stop' && method === 'POST') {
    return sendJson(res, 200, { ok: true, ...(await manager.stop()) });
  }
  if (pathname === '/api/server/restart' && method === 'POST') {
    return sendJson(res, 200, { ok: true, ...(await manager.restart()) });
  }
  if (pathname === '/api/server/command' && method === 'POST') {
    const body = await readJsonBody(req);
    return sendJson(res, 200, { ok: true, ...(await manager.command(body.command)) });
  }
  if (pathname === '/api/server/say' && method === 'POST') {
    const body = await readJsonBody(req);
    return sendJson(res, 200, { ok: true, ...(await manager.say(body.message)) });
  }
  if (pathname === '/api/server/exec-cfg' && method === 'POST') {
    const body = await readJsonBody(req);
    return sendJson(res, 200, { ok: true, ...(await manager.execCfg(body.file)) });
  }

  if (pathname === '/api/config/server' && method === 'GET') {
    const file = searchParams.get('file') || 'server.cfg';
    return sendJson(res, 200, { ok: true, config: manager.getServerConfig(file) });
  }
  if (pathname === '/api/config/server' && (method === 'POST' || method === 'PUT')) {
    const body = await readJsonBody(req);
    const config = await manager.saveServerConfig(body.file || 'server.cfg', {
      changes: body.changes,
      raw: body.raw,
    });
    return sendJson(res, 200, { ok: true, config, options: store.options });
  }

  if (pathname === '/api/files' && method === 'GET') {
    return sendJson(res, 200, { ok: true, files: manager.listCfgFiles() });
  }
  if (pathname === '/api/files/content' && method === 'GET') {
    return sendJson(res, 200, { ok: true, file: manager.readCfgFile(searchParams.get('name') || '') });
  }
  if (pathname === '/api/files/content' && (method === 'POST' || method === 'PUT')) {
    const body = await readJsonBody(req);
    const file = await manager.writeCfgFile(body.name || '', body.content ?? '');
    return sendJson(res, 200, { ok: true, file, options: store.options });
  }
  if (pathname === '/api/files/create' && method === 'POST') {
    const body = await readJsonBody(req);
    const file = manager.createCfgFile(body.name || '', body.from || '');
    return sendJson(res, 200, { ok: true, file });
  }

  if (pathname === '/api/plugins' && method === 'GET') {
    return sendJson(res, 200, { ok: true, ...(await manager.listPlugins()) });
  }
  if (pathname === '/api/plugins/toggle' && method === 'POST') {
    const body = await readJsonBody(req);
    return sendJson(res, 200, {
      ok: true,
      ...(await manager.togglePlugin(body.name, Boolean(body.enabled))),
    });
  }
  if (pathname === '/api/plugins/remove' && method === 'POST') {
    const body = await readJsonBody(req);
    return sendJson(res, 200, {
      ok: true,
      ...(await manager.removePlugin(body.name, Boolean(body.enabled))),
    });
  }
  if (pathname === '/api/plugins/upload' && method === 'POST') {
    const filename = searchParams.get('filename') || '';
    return handleUpload(req, res, filename);
  }

  if (pathname === '/api/maps' && method === 'GET') {
    return sendJson(res, 200, { ok: true, maps: manager.getMaps() });
  }
  if (pathname === '/api/map/change' && method === 'POST') {
    const body = await readJsonBody(req);
    return sendJson(res, 200, { ok: true, ...(await manager.changeMap(body.map)) });
  }
  if (pathname === '/api/player/kick' && method === 'POST') {
    const body = await readJsonBody(req);
    return sendJson(res, 200, { ok: true, ...(await manager.kick(body.userId, body.reason)) });
  }
  if (pathname === '/api/player/ban' && method === 'POST') {
    const body = await readJsonBody(req);
    return sendJson(res, 200, { ok: true, ...(await manager.ban(body.userId, body.minutes, body.reason)) });
  }

  if (pathname === '/api/panel' && method === 'GET') {
    return sendJson(res, 200, { ok: true, panel: manager.getPanelInfo() });
  }
  if (pathname === '/api/panel/password' && method === 'POST') {
    const body = await readJsonBody(req);
    store.changePassword(body.current || '', body.next || '');
    const token = store.createSession();
    res.setHeader('Set-Cookie', sessionCookie(token));
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/system/steam/start' && method === 'POST') {
    return sendJson(res, 200, { ok: true, ...(await manager.startSteam()) });
  }
  if (pathname === '/api/system/open-folder' && method === 'POST') {
    const body = await readJsonBody(req);
    return sendJson(res, 200, { ok: true, ...manager.openFolder(body.folder) });
  }

  return sendError(res, 404, 'Неизвестный метод API');
}

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'"
  );

  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
  } catch {
    res.writeHead(400);
    return res.end('Bad request');
  }

  if (url.pathname.startsWith('/api/')) {
    try {
      if (!checkOrigin(req)) return sendError(res, 403, 'Недопустимый источник запроса');
      await handleApi(req, res, url);
    } catch (err) {
      if (res.writableEnded) return;
      const status = err.statusCode || (err.code === 'BAD_PASSWORD' ? 401 : err.code === 'WEAK_PASSWORD' ? 400 : 500);
      if (status >= 500) console.error('[api]', err);
      sendError(res, status, err.message || 'Внутренняя ошибка', err.code);
    }
    return;
  }

  if (serveStatic(req, res, url.pathname)) return;

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not found');
});

server.headersTimeout = 60 * 1000;
server.requestTimeout = 30 * 60 * 1000;

function displayHost(bind) {
  return bind === '0.0.0.0' || bind === '::' ? '127.0.0.1' : bind;
}

async function main() {
  await manager.init();
  const { bind, port } = store.config;
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`\n  Ошибка: порт ${port} уже занят. Закройте другую панель или измените port в panel/data/config.json.\n`);
    } else {
      console.error('\n  Ошибка HTTP-сервера:', err.message, '\n');
    }
    process.exit(1);
  });
  server.listen(port, bind, () => {
    const url = `http://${displayHost(bind)}:${port}`;
    console.log('');
    console.log('  ============================================');
    console.log('   CS:SO 2.0 — Server Panel');
    console.log('  ============================================');
    console.log(`   Адрес:  ${url}`);
    console.log(`   Игра:   ${manager.gameDir}`);
    if (store.isDefaultPassword()) {
      console.log('   Логин:  admin');
      console.log('   Пароль: admin   <-- смените после входа!');
    } else {
      console.log('   Пароль панели задан в panel/data/config.json');
    }
    console.log('  ============================================');
    console.log('');

    if (process.argv.includes('--open')) {
      const child = spawn('cmd.exe', ['/c', 'start', '', url], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.unref();
    }
  });
}

process.on('SIGINT', () => {
  console.log('\n  Остановка панели...');
  manager.shutdown();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500);
});
process.on('SIGTERM', () => {
  manager.shutdown();
  process.exit(0);
});
process.on('uncaughtException', (err) => {
  console.error('[uncaught]', err);
});
process.on('unhandledRejection', (err) => {
  console.error('[unhandled]', err);
});

main().catch((err) => {
  console.error('Не удалось запустить панель:', err);
  process.exit(1);
});
