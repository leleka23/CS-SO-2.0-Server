/* CS:SO 2.0 — Server Panel frontend */
(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const PAGE_TITLES = {
    dashboard: 'Обзор',
    console: 'Консоль',
    server: 'Настройки сервера',
    startup: 'Запуск',
    configs: 'Конфиги',
    plugins: 'Плагины',
    maps: 'Карты',
    panel: 'Панель',
  };

  const state = {
    meta: null,
    status: null,
    logs: [],
    lastLogId: 0,
    unseen: 0,
    page: 'dashboard',
    pollTimer: null,
    statusPending: null,
    events: null,
    entered: false,
    settingsLoaded: false,
    settingsFile: 'server.cfg',
    settingsTab: 'form',
    settingsDirty: false,
    settingsConfig: null,
    files: null,
    fileCurrent: null,
    fileDirty: false,
    pluginsLoaded: false,
    maps: null,
    consoleAutoScroll: true,
  };

  /* ============================================================
     UTILS
     ============================================================ */
  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[ch]));
  }

  function formatUptime(ms) {
    if (!ms || ms < 0) return '—';
    const total = Math.floor(ms / 1000);
    const d = Math.floor(total / 86400);
    const h = Math.floor((total % 86400) / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (d) return `${d} д ${h} ч`;
    if (h) return `${h} ч ${m} мин`;
    if (m) return `${m} мин ${s} сек`;
    return `${s} сек`;
  }

  function timeOf(ts) {
    try {
      return new Date(ts).toLocaleTimeString('ru-RU', { hour12: false });
    } catch {
      return '';
    }
  }

  function dateTimeOf(ts) {
    try {
      return new Date(ts).toLocaleString('ru-RU', { hour12: false });
    } catch {
      return '';
    }
  }

  function formatSize(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 Б';
    const units = ['Б', 'КБ', 'МБ', 'ГБ'];
    const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
    const v = bytes / Math.pow(1024, i);
    return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
  }

  function findMode(typeId, modeId) {
    const type = state.meta?.gameModes?.find((t) => t.id === typeId);
    if (!type) return null;
    const mode = type.modes.find((m) => m.id === modeId);
    if (!mode) return null;
    return { type, mode };
  }

  function modeLabel(typeId, modeId) {
    const found = findMode(typeId, modeId);
    return found ? `${found.type.label} / ${found.mode.label}` : `${typeId} / ${modeId}`;
  }

  function statusClass(status) {
    if (!status || !status.running) return 'offline';
    if (status.rcon?.online) return 'online';
    return 'starting';
  }

  function showToast(message, type = 'info', timeout = 4200) {
    const icons = { success: '✓', error: '!', warn: '!', info: 'i' };
    const root = $('#toasts');
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.innerHTML = `<span class="toast-icon">${icons[type] || 'i'}</span><span>${escapeHtml(message)}</span>`;
    root.appendChild(el);
    setTimeout(() => {
      el.classList.add('out');
      setTimeout(() => el.remove(), 250);
    }, timeout);
  }

  class ApiError extends Error {
    constructor(message, status) {
      super(message);
      this.status = status;
    }
  }

  async function api(path, { method = 'GET', body } = {}) {
    const init = { method, credentials: 'same-origin', headers: {} };
    if (body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const res = await fetch(path, init);
    let data = null;
    try { data = await res.json(); } catch { /* ignore */ }
    if (res.status === 401) {
      showLogin();
      throw new ApiError('Требуется авторизация', 401);
    }
    if (!res.ok || !data || data.ok === false) {
      throw new ApiError(data?.error || `Ошибка запроса (${res.status})`, res.status);
    }
    return data;
  }

  function setLoading(btn, loading) {
    if (!btn) return;
    btn.classList.toggle('loading', loading);
    btn.disabled = loading;
  }

  function markDirty(el) {
    if (el) el.classList.add('dirty');
  }

  /* ============================================================
     MODAL
     ============================================================ */
  function closeModal() {
    $('#modal-root').innerHTML = '';
  }

  function confirmAction({ title, message, confirmText = 'Подтвердить', cancelText = 'Отмена', danger = true }) {
    return new Promise((resolve) => {
      const root = $('#modal-root');
      root.innerHTML = `
        <div class="modal-backdrop">
          <div class="modal" role="dialog" aria-modal="true">
            <div class="modal-icon"><svg><use href="#i-warning"/></svg></div>
            <h3>${escapeHtml(title)}</h3>
            <p>${escapeHtml(message)}</p>
            <div class="modal-actions">
              <button class="btn btn-ghost" data-modal-cancel>${escapeHtml(cancelText)}</button>
              <button class="btn ${danger ? 'btn-danger-ghost' : 'btn-primary'}" data-modal-ok>${escapeHtml(confirmText)}</button>
            </div>
          </div>
        </div>`;
      const done = (value) => {
        closeModal();
        document.removeEventListener('keydown', onKey);
        resolve(value);
      };
      const onKey = (e) => {
        if (e.key === 'Escape') done(false);
        if (e.key === 'Enter') done(true);
      };
      document.addEventListener('keydown', onKey);
      $('[data-modal-ok]', root).addEventListener('click', () => done(true));
      $('[data-modal-cancel]', root).addEventListener('click', () => done(false));
      const backdrop = $('.modal-backdrop', root);
      backdrop.addEventListener('click', (e) => { if (e.target === backdrop) done(false); });
      $('[data-modal-ok]', root).focus();
    });
  }

  function banDialog(player) {
    return new Promise((resolve) => {
      const root = $('#modal-root');
      root.innerHTML = `
        <div class="modal-backdrop">
          <div class="modal" role="dialog" aria-modal="true">
            <div class="modal-icon"><svg><use href="#i-shield"/></svg></div>
            <h3>Забанить игрока</h3>
            <p>${escapeHtml(player.name)} <span class="mono">#${player.userId}</span></p>
            <div class="modal-field">
              <label for="ban-minutes">Срок, минут (0 — навсегда)</label>
              <input id="ban-minutes" class="input" type="number" min="0" max="525600" value="0">
            </div>
            <div class="modal-field">
              <label for="ban-reason">Причина</label>
              <input id="ban-reason" class="input" maxlength="120" value="Banned by admin">
            </div>
            <div class="modal-actions">
              <button class="btn btn-ghost" data-modal-cancel>Отмена</button>
              <button class="btn btn-danger-ghost" data-modal-ok>Забанить</button>
            </div>
          </div>
        </div>`;
      const done = (value) => {
        closeModal();
        document.removeEventListener('keydown', onKey);
        resolve(value);
      };
      const onKey = (e) => { if (e.key === 'Escape') done(null); };
      document.addEventListener('keydown', onKey);
      $('[data-modal-cancel]', root).addEventListener('click', () => done(null));
      $('[data-modal-ok]', root).addEventListener('click', () => {
        done({
          minutes: Number.parseInt($('#ban-minutes', root).value, 10) || 0,
          reason: $('#ban-reason', root).value || 'Banned by admin',
        });
      });
      const backdrop = $('.modal-backdrop', root);
      backdrop.addEventListener('click', (e) => { if (e.target === backdrop) done(null); });
      $('#ban-minutes', root).focus();
    });
  }

  /* ============================================================
     AUTH / LIFECYCLE
     ============================================================ */
  async function checkSession() {
    try {
      const data = await api('/api/session');
      if (data.authenticated) await enterApp();
      else showLogin();
    } catch {
      showLogin();
    }
  }

  function showLogin() {
    if (state.events) { state.events.close(); state.events = null; }
    if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
    state.entered = false;
    $('#app').classList.add('hidden');
    $('#login-screen').classList.remove('hidden');
    setTimeout(() => $('#login-password')?.focus(), 80);
  }

  async function enterApp() {
    $('#login-screen').classList.add('hidden');
    $('#app').classList.remove('hidden');
    $('#login-error').classList.add('hidden');
    if (state.entered) return;
    state.entered = true;

    await loadMeta();
    await loadInitialLogs();
    await refreshStatus(true);
    connectEvents();

    if (!state.pollTimer) {
      state.pollTimer = setInterval(() => {
        if (!document.hidden) refreshStatus(false);
      }, 4000);
    }

    const hash = (location.hash || '').replace('#', '');
    navigate(PAGE_TITLES[hash] ? hash : 'dashboard', { push: false });
  }

  async function logout() {
    try { await api('/api/logout', { method: 'POST', body: {} }); } catch { /* ignore */ }
    showLogin();
  }

  /* ============================================================
     META
     ============================================================ */
  async function loadMeta() {
    const data = await api('/api/meta');
    state.meta = data;
    state.maps = data.maps;
    fillFileSelect();
    fillStartupFromOptions();
  }

  function fillFileSelect() {
    const select = $('#settings-file');
    if (!select || !state.meta) return;
    const parts = [`<option value="server.cfg">server.cfg — общие настройки</option>`];
    for (const type of state.meta.gameModes) {
      for (const mode of type.modes) {
        // Custom mode has no gamemode_<mode>_server.cfg override file.
        if (mode.id === 'custom') continue;
        const file = `gamemode_${mode.id}_server.cfg`;
        const current = state.meta.options.gameMode === mode.id ? ' ★' : '';
        parts.push(`<option value="${file}">${escapeHtml(file)} — ${escapeHtml(type.label)} / ${escapeHtml(mode.label)}${current}</option>`);
      }
    }
    select.innerHTML = parts.join('');
    select.value = state.settingsFile;
  }

  /* ============================================================
     STATUS
     ============================================================ */
  async function refreshStatus(force = false) {
    if (!state.entered) return;
    if (state.statusPending) return state.statusPending;
    const btn = $('#refresh-status');
    if (force) btn?.classList.add('spinning');
    state.statusPending = api(`/api/status${force ? '?force=1' : ''}`)
      .then((data) => {
        state.status = data.status;
        renderStatus();
      })
      .catch((err) => {
        if (err.status !== 401) showToast(err.message, 'error');
      })
      .finally(() => {
        state.statusPending = null;
        btn?.classList.remove('spinning');
      });
    return state.statusPending;
  }

  function renderStatus() {
    const s = state.status;
    if (!s) return;

    const cls = statusClass(s);
    const top = $('#top-status');
    const topText = $('#top-status-text');
    top.className = `status-pill ${cls}`;
    let label = 'Выключен';
    if (cls === 'online') label = 'В сети';
    else if (cls === 'starting') label = s.uptimeMs > 30000 ? 'Без RCON' : 'Запускается…';
    topText.textContent = label;

    $('#top-addr').textContent = `127.0.0.1:${s.options.serverPort}`;

    const sideDot = $('#side-dot');
    sideDot.className = `dot ${cls === 'online' ? 'online' : cls === 'starting' ? 'warn' : 'offline'}`;
    $('#side-status-text').textContent = cls === 'online' ? 'Сервер в сети' : cls === 'starting' ? 'Сервер запускается' : 'Сервер выключен';
    $('#side-status-sub').textContent = s.running
      ? `${s.map} · ${s.rcon?.online ? (s.rcon.players + ' игроков') : 'RCON нет'}`
      : `порт ${s.options.serverPort}`;

    renderWarnings(s);
    renderDashboard(s);
    renderStartupStatus(s);
    renderConsoleStatus(s);
    renderMapsCurrent(s);
  }

  function renderWarnings(s) {
    const root = $('#global-warnings');
    const list = s.warnings || [];
    if (!list.length) {
      root.innerHTML = '';
      return;
    }
    root.innerHTML = list.map((w) => {
      let action = '';
      if (w.action === 'start-steam') action = '<button class="btn btn-small btn-ghost" data-warning-action="start-steam">Запустить Steam</button>';
      else if (w.action === 'open-panel-settings') action = '<button class="btn btn-small btn-ghost" data-warning-action="open-panel-settings">Сменить пароль</button>';
      return `<div class="warning ${w.severity}">
        <svg><use href="#i-warning"/></svg>
        <span class="warning-text">${escapeHtml(w.text)}</span>
        ${action}
      </div>`;
    }).join('');
  }

  function renderDashboard(s) {
    const opts = s.options || {};
    const mode = modeLabel(opts.gameType, opts.gameMode);
    $('#dash-hostname').textContent = s.rcon?.hostname || 'Source Offensive Server';
    $('#dash-mode').textContent = mode;
    $('#dash-map').textContent = s.map || opts.map || '—';
    $('#dash-exe').textContent = opts.exe || '—';

    const orb = $('#dash-orb');
    const cls = statusClass(s);
    orb.className = `status-orb ${cls}`;
    $('#dash-state').textContent = cls === 'online' ? 'Сервер в сети' : cls === 'starting' ? 'Запускается' : 'Сервер выключен';
    $('#dash-uptime').textContent = s.running ? `uptime ${formatUptime(s.uptimeMs)}` : 'нет соединения';

    const players = s.rcon?.online ? s.rcon.players : 0;
    const maxPlayers = s.rcon?.online && s.rcon.maxplayers ? s.rcon.maxplayers : opts.maxplayers;
    $('#stat-players').innerHTML = `${players} <span>/ ${maxPlayers}</span>`;
    $('#stat-players-sub').textContent = s.rcon?.online ? 'подключено через RCON' : 'RCON недоступен';

    $('#stat-map').textContent = s.map || opts.map || '—';
    $('#stat-map-sub').textContent = s.portListening ? 'порт слушается' : 'порт не слушается';
    $('#stat-port').textContent = opts.serverPort;
    $('#stat-port-sub').textContent = s.portListening ? 'UDP активен' : (s.running ? 'ожидание порта' : 'не слушается');
    $('#stat-port-sub').className = `stat-sub ${s.portListening ? 'green' : (s.running ? 'red' : '')}`;

    $('#stat-steam').textContent = s.steam?.running ? 'Работает' : s.steam?.installed ? 'Не запущен' : 'Не найден';
    $('#stat-steam-sub').textContent = s.steam?.running ? 'клиент запущен' : s.steam?.installed ? 'запустите для старта' : 'проверьте установку';

    $('#info-mode').textContent = mode;
    $('#info-rcon').textContent = s.rcon?.online ? 'онлайн' : (s.rcon?.error || 'офлайн');
    $('#info-pid').textContent = s.processes?.length ? s.processes.map((p) => p.pid).join(', ') : '—';
    $('#info-tickrate').textContent = opts.tickrate ? String(opts.tickrate) : 'по умолчанию';
    $('#info-log').textContent = s.logFile || '—';
    $('#info-steam').textContent = s.steam?.running ? 'Запущен' : s.steam?.installed ? 'Установлен, не запущен' : 'Не найден';
    const steamBtn = $('#info-steam-start');
    if (steamBtn) {
      steamBtn.classList.toggle('hidden', !(s.steam?.installed && !s.steam?.running));
    }

    const startBtn = $('#btn-start');
    const stopBtn = $('#btn-stop');
    const restartBtn = $('#btn-restart');
    startBtn.disabled = s.running || startBtn.classList.contains('loading');
    stopBtn.disabled = !s.running || stopBtn.classList.contains('loading');
    restartBtn.disabled = !s.running || restartBtn.classList.contains('loading');

    const startupStart = $('#startup-start');
    const startupStop = $('#startup-stop');
    const startupRestart = $('#startup-restart');
    if (startupStart) startupStart.disabled = s.running;
    if (startupStop) startupStop.disabled = !s.running;
    if (startupRestart) startupRestart.disabled = !s.running;

    const quickMap = $('#quick-map');
    if (quickMap && document.activeElement !== quickMap) quickMap.value = s.map || opts.map;
    const quickMapBtn = $('#quick-map-btn');
    if (quickMapBtn) quickMapBtn.disabled = !s.running;
    const quickSayInput = $('#quick-say-input');
    const quickSayBtn = $('#quick-say-form button[type="submit"]');
    if (quickSayInput) quickSayInput.disabled = !s.running;
    if (quickSayBtn) quickSayBtn.disabled = !s.running;

    renderPlayers(s);
  }

  function renderPlayers(s) {
    const root = $('#players-list');
    if (!root) return;
    const players = s.rcon?.online ? (s.rcon.playerList || []) : [];
    $('#players-count').textContent = s.rcon?.online
      ? `${players.length} подключений · ${s.rcon.players} всего`
      : 'RCON недоступен';

    if (!s.running) {
      root.innerHTML = `<div class="empty-state"><svg><use href="#i-users"/></svg><span>Сервер выключен.</span></div>`;
      return;
    }
    if (!s.rcon?.online) {
      root.innerHTML = `<div class="empty-state"><svg><use href="#i-users"/></svg><span>RCON недоступен${s.rcon?.error ? ':<br>' + escapeHtml(s.rcon.error) : ''}</span></div>`;
      return;
    }
    if (!players.length) {
      root.innerHTML = `<div class="empty-state"><svg><use href="#i-users"/></svg><span>На сервере пока нет игроков.</span></div>`;
      return;
    }
    root.innerHTML = players.map((p) => {
      const initial = escapeHtml((p.name || '?').trim().charAt(0).toUpperCase() || '?');
      const pingClass = p.ping > 120 ? 'ping-bad' : 'ping-good';
      return `<div class="player-row">
        <div class="player-avatar">${initial}</div>
        <div class="player-main">
          <div class="player-name">${escapeHtml(p.name)}</div>
          <div class="player-id">#${p.userId} · ${escapeHtml(p.uniqueId)} · ${escapeHtml(p.connected)}</div>
        </div>
        <div class="player-stats">
          <span class="${pingClass}">${p.ping} ms</span>
          <span>${escapeHtml(p.state)}</span>
        </div>
        <div class="player-actions">
          <button class="btn btn-ghost" data-kick="${p.userId}" data-name="${escapeHtml(p.name)}">Кик</button>
          <button class="btn btn-danger-ghost" data-ban="${p.userId}" data-name="${escapeHtml(p.name)}">Бан</button>
        </div>
      </div>`;
    }).join('');
  }

  function renderStartupStatus(s) {
    const steamDot = $('#steam-dot');
    const steamText = $('#steam-state-text');
    const steamPath = $('#steam-path');
    const steamBtn = $('#startup-steam');
    if (steamDot) {
      steamDot.className = `dot ${s.steam?.running ? 'online' : s.steam?.installed ? 'warn' : 'offline'}`;
      steamText.textContent = s.steam?.running ? 'Steam запущен' : s.steam?.installed ? 'Steam не запущен' : 'Steam не найден';
      steamPath.textContent = s.steam?.path || 'Путь не определён';
      steamBtn.disabled = !s.steam?.installed || s.steam?.running;
      steamBtn.textContent = s.steam?.running ? 'Steam уже запущен' : s.steam?.installed ? 'Запустить Steam' : 'Steam не найден';
    }
    const hint = $('#steam-hint');
    if (hint) {
      hint.textContent = s.steam?.running
        ? 'Steam запущен. Можно стартовать сервер.'
        : 'Если сервер зависает на заставке и не открывает порт — проверьте, запущен ли Steam.';
    }
  }

  function renderConsoleStatus(s) {
    const chip = $('#console-rcon-chip');
    if (!chip) return;
    chip.className = 'chip';
    if (s.rcon?.online) {
      chip.classList.add('green');
      chip.textContent = 'RCON: онлайн';
      chip.title = '';
    } else if (s.running) {
      chip.classList.add('red');
      chip.textContent = 'RCON: нет ответа';
      chip.title = s.rcon?.error || '';
    } else {
      chip.textContent = 'RCON: сервер выключен';
    }
  }

  function renderMapsCurrent(s) {
    const chip = $('#maps-current');
    if (chip) chip.textContent = `Текущая: ${s.map || '—'}`;
    if (state.page === 'maps' && state.maps) renderMaps();
  }

  /* ============================================================
     LOGS / CONSOLE
     ============================================================ */
  async function loadInitialLogs() {
    const out = $('#console-output');
    const preview = $('#console-preview');
    if (out) out.innerHTML = '';
    if (preview) preview.textContent = '';
    state.logs = [];
    state.lastLogId = 0;
    state.unseen = 0;
    updateConsoleBadge();
    try {
      const data = await api('/api/logs?limit=400');
      for (const entry of data.lines || []) {
        if (entry.id <= state.lastLogId) continue;
        state.lastLogId = entry.id;
        state.logs.push(entry);
        addConsoleLine(entry, true);
      }
      renderConsolePreview();
      scrollConsole();
    } catch (err) {
      if (err.status !== 401) showToast(err.message, 'error');
    }
  }

  function addConsoleLine(entry, initial = false) {
    const out = $('#console-output');
    if (!out) return;
    if (out.children.length > 2400) {
      const remove = out.children.length - 2400;
      for (let i = 0; i < remove; i++) out.removeChild(out.firstChild);
    }
    const div = document.createElement('div');
    div.className = `console-line src-${entry.src || 'server'}`;
    if (entry.src !== 'server') {
      const ts = document.createElement('span');
      ts.className = 'ts';
      ts.textContent = timeOf(entry.t);
      div.appendChild(ts);
    }
    div.appendChild(document.createTextNode(entry.text));
    out.appendChild(div);
    if (state.consoleAutoScroll && !initial) scrollConsole();
    if (state.page !== 'console' && !initial) {
      state.unseen++;
      updateConsoleBadge();
    }
  }

  function handleLogEntry(entry) {
    if (!entry || entry.id <= state.lastLogId) return;
    state.lastLogId = entry.id;
    state.logs.push(entry);
    if (state.logs.length > 2500) state.logs.splice(0, state.logs.length - 2500);
    addConsoleLine(entry);
    renderConsolePreview();
  }

  function renderConsolePreview() {
    const preview = $('#console-preview');
    if (!preview) return;
    const lines = state.logs.slice(-9);
    preview.textContent = lines.length ? lines.map((e) => e.text).join('\n') : 'Лог пока пуст.';
    preview.scrollTop = preview.scrollHeight;
  }

  function scrollConsole() {
    const out = $('#console-output');
    if (out) out.scrollTop = out.scrollHeight;
  }

  function updateConsoleBadge() {
    const badge = $('#console-badge');
    if (!badge) return;
    badge.textContent = state.unseen > 99 ? '99+' : String(state.unseen);
    badge.classList.toggle('hidden', state.unseen === 0 || state.page === 'console');
  }

  function connectEvents() {
    if (state.events) state.events.close();
    const es = new EventSource('/api/events');
    state.events = es;
    es.onopen = () => {
      syncLogs().catch(() => {});
    };
    es.onmessage = (e) => {
      try {
        const entry = JSON.parse(e.data);
        handleLogEntry(entry);
      } catch { /* ignore */ }
    };
  }

  async function syncLogs() {
    const data = await api(`/api/logs?after=${state.lastLogId}`);
    for (const entry of data.lines || []) handleLogEntry(entry);
  }

  async function runConsoleCommand(command) {
    const cmd = String(command || '').trim();
    if (!cmd) return;
    const input = $('#console-input');
    if (input) input.value = '';
    addHistory(cmd);
    try {
      await api('/api/server/command', { method: 'POST', body: { command: cmd } });
      await syncLogs();
      refreshStatus(false);
    } catch (err) {
      if (err.status !== 401) showToast(err.message, 'error');
    }
  }

  function historyKey() { return 'csso.panel.cmdHistory'; }
  function getHistory() {
    try { return JSON.parse(localStorage.getItem(historyKey()) || '[]'); } catch { return []; }
  }
  function addHistory(cmd) {
    const hist = getHistory().filter((c) => c !== cmd);
    hist.unshift(cmd);
    try { localStorage.setItem(historyKey(), JSON.stringify(hist.slice(0, 50))); } catch { /* ignore */ }
    historyIndex = -1;
  }
  let historyIndex = -1;

  /* ============================================================
     SERVER ACTIONS
     ============================================================ */
  async function serverAction(action, btn, confirmOpts) {
    if (confirmOpts) {
      const ok = await confirmAction(confirmOpts);
      if (!ok) return;
    }
    setLoading(btn, true);
    try {
      const data = await api(`/api/server/${action}`, { method: 'POST', body: {} });
      if (action === 'start') {
        if (data.detected === false) showToast('Процесс не обнаружен за 12 секунд. Проверьте Steam и консоль.', 'warn', 7000);
        else showToast('Сервер запускается…', 'success');
      } else if (action === 'stop') {
        showToast('Сервер остановлен', 'success');
      } else if (action === 'restart') {
        showToast(data.detected === false ? 'Перезапуск запущен, но процесс пока не обнаружен' : 'Сервер перезапущен', data.detected === false ? 'warn' : 'success');
      }
      await refreshStatus(true);
    } catch (err) {
      if (err.status !== 401) showToast(err.message, 'error', 7000);
    } finally {
      setLoading(btn, false);
      renderStatus();
    }
  }

  async function startSteam(btn) {
    setLoading(btn, true);
    try {
      const data = await api('/api/system/steam/start', { method: 'POST', body: {} });
      showToast(data.started ? 'Steam запускается' : 'Steam уже запущен', 'success');
      setTimeout(() => refreshStatus(true), 1800);
    } catch (err) {
      if (err.status !== 401) showToast(err.message, 'error');
    } finally {
      setLoading(btn, false);
    }
  }

  async function changeMap(map) {
    if (!map) return;
    try {
      await api('/api/map/change', { method: 'POST', body: { map } });
      showToast(`Смена карты: ${map}`, 'success');
      setTimeout(() => refreshStatus(true), 1200);
    } catch (err) {
      if (err.status !== 401) showToast(err.message, 'error', 6000);
    }
  }

  /* ============================================================
     STARTUP OPTIONS
     ============================================================ */
  function fillStartupFromOptions() {
    if (!state.meta) return;
    const opts = state.meta.options;
    const meta = state.meta;

    const exe = $('#opt-exe');
    exe.innerHTML = meta.dedicatedExes.map((e) => `<option value="${escapeHtml(e)}">${escapeHtml(e)}</option>`).join('');
    exe.value = opts.exe;

    const map = $('#opt-map');
    map.innerHTML = meta.maps.map((m) => `<option value="${escapeHtml(m.name)}">${escapeHtml(m.name)}</option>`).join('');
    map.value = opts.map;

    const quickMap = $('#quick-map');
    if (quickMap) {
      const previous = quickMap.value;
      quickMap.innerHTML = meta.maps
        .map((m) => `<option value="${escapeHtml(m.name)}">${escapeHtml(m.name)}</option>`)
        .join('');
      quickMap.value = meta.maps.some((m) => m.name === previous) ? previous : (state.status?.map || opts.map);
    }

    const type = $('#opt-gametype');
    type.innerHTML = meta.gameModes.map((t) => `<option value="${escapeHtml(t.id)}">${escapeHtml(t.label)}</option>`).join('');
    type.value = opts.gameType;
    fillGamemodeSelect(opts.gameMode);

    $('#opt-port').value = opts.serverPort;
    $('#opt-maxplayers').value = opts.maxplayers;
    $('#opt-tickrate').value = opts.tickrate;
    $('#opt-rcon').value = opts.rconPassword;
    $('#opt-extra').value = opts.extraArgs || '';
    $('#opt-insecure').checked = Boolean(opts.insecure);
    updateLaunchPreview();
    $('#startup-save-state').textContent = '';
    $('#startup-save-state').className = 'save-state';
  }

  function fillGamemodeSelect(selected) {
    const typeId = $('#opt-gametype').value;
    const type = state.meta?.gameModes.find((t) => t.id === typeId);
    const select = $('#opt-gamemode');
    if (!type) return;
    select.innerHTML = type.modes.map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.label)} · ${m.maxPlayers} игроков</option>`).join('');
    select.value = selected && type.modes.some((m) => m.id === selected) ? selected : type.modes[0].id;
    updateMaxplayersHint();
  }

  function updateMaxplayersHint() {
    const typeId = $('#opt-gametype').value;
    const modeId = $('#opt-gamemode').value;
    const found = findMode(typeId, modeId);
    const hint = $('#opt-maxplayers')?.parentElement?.querySelector('small');
    if (found && hint) hint.textContent = `Для режима ${found.mode.label} рекомендуется ${found.mode.maxPlayers}`;
  }

  function buildLaunchPreview() {
    const parts = [];
    parts.push($('#opt-exe').value);
    parts.push('-game', 'csso');
    if ($('#opt-insecure').checked) parts.push('-insecure');
    parts.push('-port', $('#opt-port').value || '27015');
    parts.push('-condebug');
    const tickrate = Number.parseInt($('#opt-tickrate').value, 10);
    if (tickrate) parts.push('-tickrate', String(tickrate));
    const extra = $('#opt-extra').value.trim();
    if (extra) parts.push(extra);
    const typeId = $('#opt-gametype').value;
    const modeId = $('#opt-gamemode').value;
    const found = state.meta?.gameModes.find((t) => t.id === typeId);
    const mode = found?.modes.find((m) => m.id === modeId);
    if (found && mode) {
      parts.push('+game_type', String(found.typeIndex));
      parts.push('+game_mode', String(mode.modeIndex));
    }
    parts.push('+maxplayers', $('#opt-maxplayers').value || '16');
    parts.push('+rcon_password', $('#opt-rcon').value || '***');
    parts.push('+map', $('#opt-map').value || 'de_dust2_go');
    return parts.join(' ');
  }

  function updateLaunchPreview() {
    const el = $('#launch-preview');
    if (el) el.textContent = buildLaunchPreview();
  }

  async function saveStartup({ quiet = false } = {}) {
    const typeId = $('#opt-gametype').value;
    const modeId = $('#opt-gamemode').value;
    const serverPort = Number.parseInt($('#opt-port').value, 10);
    const maxplayers = Number.parseInt($('#opt-maxplayers').value, 10);
    const tickrate = Number.parseInt($('#opt-tickrate').value, 10);
    if (!(serverPort >= 1 && serverPort <= 65535)) throw new Error('Порт должен быть от 1 до 65535');
    if (!(maxplayers >= 1 && maxplayers <= 64)) throw new Error('Максимум игроков — от 1 до 64');
    if (!(tickrate >= 0 && tickrate <= 1000)) throw new Error('Некорректный тикрейт');
    const rcon = $('#opt-rcon').value.trim();
    if (!/^[\x21-\x7e]{4,64}$/.test(rcon)) throw new Error('Пароль RCON: 4–64 символа, только латиница, цифры и знаки без пробелов');

    const body = {
      exe: $('#opt-exe').value,
      serverPort,
      maxplayers,
      tickrate,
      map: $('#opt-map').value,
      gameType: typeId,
      gameMode: modeId,
      rconPassword: rcon,
      extraArgs: $('#opt-extra').value.trim(),
      insecure: $('#opt-insecure').checked,
    };
    const data = await api('/api/options', { method: 'POST', body });
    state.meta.options = data.options;
    if (!quiet) {
      showToast(data.requiresRestart ? 'Параметры сохранены. Изменения вступят после перезапуска.' : 'Параметры сохранены', 'success', 5500);
    }
    fillStartupFromOptions();
    refreshStatus(true);
    return data;
  }

  /* ============================================================
     SERVER SETTINGS
     ============================================================ */
  const TOGGLE = [
    { v: '0', t: 'Выключено' },
    { v: '1', t: 'Включено' },
  ];

  const SETTINGS_GROUPS = [
    {
      title: 'Основное',
      fields: [
        { key: 'hostname', label: 'Название сервера', type: 'text', def: 'Source Offensive Server', wide: true, hint: 'Отображается в браузере серверов и в статусе' },
        { key: 'sv_password', label: 'Пароль на вход', type: 'text', def: '', hint: 'Пусто — сервер без пароля' },
        { key: 'rcon_password', label: 'Пароль RCON', type: 'text', hint: 'Синхронизируется с параметрами запуска' },
        { key: 'sv_lan', label: 'LAN-режим', type: 'select', def: '0', options: TOGGLE },
        {
          key: 'sv_region', label: 'Регион', type: 'select', def: '255', options: [
            { v: '255', t: 'Весь мир' }, { v: '3', t: 'Европа' }, { v: '0', t: 'US East' },
            { v: '1', t: 'US West' }, { v: '2', t: 'Южная Америка' }, { v: '4', t: 'Азия' },
            { v: '5', t: 'Австралия' },
          ],
        },
        { key: 'sv_tags', label: 'Теги сервера', type: 'text', def: '', hint: 'Например: csso,fun,ru' },
        {
          key: 'sv_pure', label: 'sv_pure', type: 'select', def: '0', options: [
            { v: '0', t: 'Выключено (все файлы)' }, { v: '1', t: 'Только whitelisted' }, { v: '2', t: 'Строгий режим' },
          ],
        },
        { key: 'sv_cheats', label: 'Читы', type: 'select', def: '0', options: TOGGLE, hint: 'Для обычного сервера — выключено' },
      ],
    },
    {
      title: 'Сеть и загрузки',
      fields: [
        { key: 'sv_downloadurl', label: 'FastDL URL', type: 'text', def: '', wide: true, hint: 'Необязательно: http(s) адрес с материалами' },
        { key: 'sv_allowdownload', label: 'Разрешить скачивание', type: 'select', def: '1', options: TOGGLE },
        { key: 'sv_allowupload', label: 'Разрешить загрузку', type: 'select', def: '1', options: TOGGLE },
        { key: 'sv_minrate', label: 'sv_minrate', type: 'number', def: '0' },
        { key: 'sv_maxrate', label: 'sv_maxrate', type: 'number', def: '0', hint: '0 — без ограничения' },
        { key: 'sv_mincmdrate', label: 'sv_mincmdrate', type: 'number', def: '10' },
        { key: 'sv_maxcmdrate', label: 'sv_maxcmdrate', type: 'number', def: '66' },
        { key: 'sv_minupdaterate', label: 'sv_minupdaterate', type: 'number', def: '10' },
        { key: 'sv_maxupdaterate', label: 'sv_maxupdaterate', type: 'number', def: '66' },
      ],
    },
    {
      title: 'Игровой процесс',
      fields: [
        { key: 'mp_friendlyfire', label: 'Friendly fire', type: 'select', def: '0', options: TOGGLE },
        { key: 'mp_autoteambalance', label: 'Автобаланс команд', type: 'select', def: '1', options: TOGGLE },
        { key: 'mp_limitteams', label: 'Лимит разницы команд', type: 'number', def: '2' },
        { key: 'mp_maxrounds', label: 'Максимум раундов', type: 'number', def: '24' },
        { key: 'mp_roundtime', label: 'Время раунда (мин)', type: 'number', def: '1.92', step: '0.01' },
        { key: 'mp_timelimit', label: 'Лимит карты (мин)', type: 'number', def: '0', hint: '0 — без ограничения' },
        { key: 'mp_freezetime', label: 'Freeze time (сек)', type: 'number', def: '10' },
        { key: 'mp_startmoney', label: 'Стартовые деньги', type: 'number', def: '800' },
        { key: 'mp_buytime', label: 'Время закупки (сек)', type: 'number', def: '20' },
        { key: 'mp_warmuptime', label: 'Разминка (сек)', type: 'number', def: '60' },
        { key: 'mp_warmup_num_players_to_start', label: 'Игроков для старта', type: 'number', def: '0' },
        { key: 'mp_halftime', label: 'Смена сторон', type: 'select', def: '1', options: TOGGLE },
        { key: 'mp_match_can_clinch', label: 'Досрочная победа', type: 'select', def: '0', options: TOGGLE },
        {
          key: 'mp_forcecamera', label: 'Камера после смерти', type: 'select', def: '0', options: [
            { v: '0', t: 'Свободная' }, { v: '1', t: 'Только за командой' }, { v: '2', t: 'Только наблюдение' },
          ],
        },
        {
          key: 'mp_solid_teammates', label: 'Столкновения с союзниками', type: 'select', def: '0', options: [
            { v: '0', t: 'Выключено' }, { v: '1', t: 'Включено' }, { v: '2', t: 'Только для своих' },
          ],
        },
        { key: 'sv_alltalk', label: 'Alltalk', type: 'select', def: '0', options: TOGGLE },
        { key: 'sv_deadtalk', label: 'Разговоры мёртвых', type: 'select', def: '1', options: TOGGLE },
        { key: 'sv_talk_enemy_living', label: 'Враг слышит живых', type: 'select', def: '0', options: TOGGLE },
        { key: 'sv_talk_enemy_dead', label: 'Враг слышит мёртвых', type: 'select', def: '0', options: TOGGLE },
        { key: 'mp_weapons_allow_typecount', label: 'Лимит типов оружия', type: 'number', def: '-1', hint: '-1 — без ограничений' },
        { key: 'mp_weapons_allow_taser', label: 'Лимит тазеров', type: 'number', def: '5', hint: '-1 — без ограничений' },
        { key: 'mp_randomspawn', label: 'Случайный респавн', type: 'select', def: '0', options: TOGGLE },
        {
          key: 'sv_infinite_ammo', label: 'Бесконечные патроны', type: 'select', def: '0', options: [
            { v: '0', t: 'Выключено' }, { v: '1', t: 'Бесконечный запас' }, { v: '2', t: 'Бесконечная обойма' },
          ],
        },
        { key: 'ammo_grenade_limit_total', label: 'Лимит гранат', type: 'number', def: '4' },
      ],
    },
    {
      title: 'Боты',
      fields: [
        { key: 'bot_quota', label: 'Количество ботов', type: 'number', def: '0', hint: '0 — боты не добавляются' },
        {
          key: 'bot_difficulty', label: 'Сложность ботов', type: 'select', def: '1', options: [
            { v: '0', t: 'Лёгкие' }, { v: '1', t: 'Обычные' }, { v: '2', t: 'Сложные' }, { v: '3', t: 'Эксперты' },
          ],
        },
        { key: 'bot_join_after_player', label: 'Боты после входа игрока', type: 'select', def: '1', options: TOGGLE },
        { key: 'bot_stop', label: 'Заморозить ботов', type: 'select', def: '0', options: TOGGLE },
      ],
    },
  ];

  async function loadSettings(file) {
    if (!file) file = state.settingsFile || 'server.cfg';
    const data = await api(`/api/config/server?file=${encodeURIComponent(file)}`);
    state.settingsFile = file;
    state.settingsConfig = data.config;
    state.settingsDirty = false;
    $('#settings-file').value = file;
    renderSettings();
  }

  function renderSettings() {
    const config = state.settingsConfig;
    if (!config) return;
    const fileState = $('#settings-file-state');
    fileState.textContent = config.exists
      ? `${config.path} · ${formatSize(config.size)} · изменён ${dateTimeOf(config.mtime)}`
      : `${config.path} · файл ещё не создан (будет создан при сохранении)`;

    const form = $('#settings-form');
    form.innerHTML = SETTINGS_GROUPS.map((group) => {
      const fields = group.fields.map((f) => {
        const value = config.values[f.key] !== undefined ? config.values[f.key] : (f.def ?? '');
        const id = `set-${f.key}`;
        let control = '';
        if (f.type === 'select') {
          control = `<select id="${id}" class="input" data-key="${f.key}" data-initial="${escapeHtml(value)}">${(f.options || []).map((o) =>
            `<option value="${escapeHtml(o.v)}" ${String(o.v) === String(value) ? 'selected' : ''}>${escapeHtml(o.t)}</option>`
          ).join('')}</select>`;
        } else {
          control = `<input id="${id}" class="input" type="${f.type === 'number' ? 'number' : 'text'}" ${f.step ? `step="${f.step}"` : ''} data-key="${f.key}" data-initial="${escapeHtml(value)}" value="${escapeHtml(value)}" ${f.hint && f.key === 'rcon_password' ? 'autocomplete="off" spellcheck="false"' : ''}>`;
        }
        return `<div class="field ${f.wide ? 'field-wide' : ''}">
          <label for="${id}">${escapeHtml(f.label)}</label>
          ${control}
          ${f.hint ? `<small>${escapeHtml(f.hint)}</small>` : ''}
        </div>`;
      }).join('');
      return `<div class="settings-group"><h3>${escapeHtml(group.title)}</h3><div class="fields-grid">${fields}</div></div>`;
    }).join('');

    $('#settings-raw-text').value = config.raw || '';
    $('#settings-file-state').title = config.path;
    setSettingsTab(state.settingsTab, true);
    updateSettingsDirtyUi();
  }

  function setSettingsTab(tab, force = false) {
    if (!force && tab === 'raw' && state.settingsDirty) {
      showToast('В форме есть несохранённые изменения — исходник показывает сохранённую версию.', 'warn', 6000);
    }
    state.settingsTab = tab;
    $$('#settings-tabs .tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    $('#settings-panel-form').classList.toggle('hidden', tab !== 'form');
    $('#settings-panel-raw').classList.toggle('hidden', tab !== 'raw');
  }

  function updateSettingsDirtyUi() {
    const el = $('#settings-save-state');
    if (!el) return;
    if (state.settingsDirty) {
      el.textContent = 'Есть несохранённые изменения';
      el.className = 'save-state dirty';
    } else {
      el.textContent = '';
      el.className = 'save-state';
    }
  }

  function markSettingsDirty() {
    state.settingsDirty = true;
    updateSettingsDirtyUi();
  }

  function collectSettingsChanges() {
    const changes = {};
    $$('#settings-form [data-key]').forEach((input) => {
      const initial = input.dataset.initial ?? '';
      const value = input.value;
      if (String(value) !== String(initial)) changes[input.dataset.key] = value;
    });
    return changes;
  }

  async function saveSettings() {
    if (!state.settingsConfig) return;
    const btn = $('#settings-save');
    setLoading(btn, true);
    try {
      if (state.settingsTab === 'raw') {
        const raw = $('#settings-raw-text').value;
        if (raw === (state.settingsConfig.raw || '')) {
          showToast('Изменений нет', 'info');
          return;
        }
        const data = await api('/api/config/server', { method: 'POST', body: { file: state.settingsFile, raw } });
        state.settingsConfig = data.config;
        state.settingsDirty = false;
        if (data.options) state.meta.options = data.options;
        renderSettings();
        showToast('Исходник сохранён', 'success');
      } else {
        const changes = collectSettingsChanges();
        if (!Object.keys(changes).length) {
          showToast('Изменений нет', 'info');
          return;
        }
        if (changes.rcon_password !== undefined) {
          if (!/^[\x21-\x7e]{4,64}$/.test(changes.rcon_password)) throw new Error('Пароль RCON: 4–64 символа без пробелов');
        }
        const data = await api('/api/config/server', { method: 'POST', body: { file: state.settingsFile, changes } });
        state.settingsConfig = data.config;
        state.settingsDirty = false;
        if (data.options) state.meta.options = data.options;
        renderSettings();
        const el = $('#settings-save-state');
        el.textContent = 'Сохранено';
        el.className = 'save-state saved';
        showToast('Настройки сохранены', 'success');
      }
      refreshStatus(true);
    } catch (err) {
      if (err.status !== 401) showToast(err.message, 'error', 6000);
    } finally {
      setLoading(btn, false);
    }
  }

  async function execSettings() {
    if (!state.settingsConfig) return;
    const btn = $('#settings-exec');
    setLoading(btn, true);
    try {
      await api('/api/server/exec-cfg', { method: 'POST', body: { file: state.settingsFile } });
      showToast(`Выполнено: exec ${state.settingsFile}`, 'success');
      await syncLogs();
    } catch (err) {
      if (err.status !== 401) showToast(err.message, 'error', 6000);
    } finally {
      setLoading(btn, false);
    }
  }

  /* ============================================================
     CONFIG FILES
     ============================================================ */
  async function loadConfigFiles(preferred) {
    try {
      const data = await api('/api/files');
      state.files = data.files;
      renderFileList();
      let target = preferred || state.fileCurrent;
      if (!target || !state.files.some((f) => f.name === target)) {
        target = state.files.find((f) => f.name === 'server.cfg')?.name || state.files[0]?.name;
      }
      if (target) await loadFileContent(target, true);
    } catch (err) {
      if (err.status !== 401) showToast(err.message, 'error');
    }
  }

  function renderFileList() {
    const files = state.files || [];
    const root = $('#file-list');
    $('#files-count').textContent = `${files.length} файлов · ${formatSize(files.reduce((a, f) => a + f.size, 0))}`;
    const mapcycleExists = files.some((f) => f.name === 'mapcycle.txt');
    $('#configs-new-mapcycle').classList.toggle('hidden', mapcycleExists);
    root.innerHTML = files.map((f) => `
      <button class="file-item ${state.fileCurrent === f.name ? 'active' : ''}" data-file="${escapeHtml(f.name)}">
        <svg><use href="#i-file"/></svg>
        <span class="file-name">${escapeHtml(f.name)}</span>
        ${f.default ? '<span class="badge">default</span>' : ''}
        <span class="file-meta">${escapeHtml(f.sizeText)}</span>
      </button>`).join('');
  }

  async function loadFileContent(name, force = false) {
    if (state.fileDirty && !force) {
      const ok = await confirmAction({
        title: 'Несохранённые изменения',
        message: 'Текущий файл изменён. Загрузить другой файл и потерять изменения?',
        confirmText: 'Загрузить',
        danger: true,
      });
      if (!ok) return;
    }
    try {
      const data = await api(`/api/files/content?name=${encodeURIComponent(name)}`);
      state.fileCurrent = name;
      state.fileDirty = false;
      $('#file-editor').value = data.file.content;
      $('#file-editor').disabled = false;
      $('#editor-name').textContent = name;
      $('#editor-path').textContent = data.file.path;
      $('#editor-state').textContent = `${formatSize(data.file.size)} · ${dateTimeOf(data.file.mtime)}`;
      $('#editor-state').className = 'save-state';
      renderFileList();
    } catch (err) {
      if (err.status !== 401) showToast(err.message, 'error');
    }
  }

  async function saveFileContent() {
    if (!state.fileCurrent) return;
    const btn = $('#editor-save');
    setLoading(btn, true);
    try {
      const data = await api('/api/files/content', {
        method: 'PUT',
        body: { name: state.fileCurrent, content: $('#file-editor').value },
      });
      state.fileDirty = false;
      $('#editor-state').textContent = `Сохранено · ${formatSize(data.file.size)}`;
      $('#editor-state').className = 'save-state saved';
      showToast('Файл сохранён', 'success');
      if (data.options) state.meta.options = data.options;
      const list = await api('/api/files');
      state.files = list.files;
      renderFileList();
      refreshStatus(true);
    } catch (err) {
      if (err.status !== 401) showToast(err.message, 'error', 6000);
    } finally {
      setLoading(btn, false);
    }
  }

  async function createMapcycle() {
    try {
      await api('/api/files/create', { method: 'POST', body: { name: 'mapcycle.txt', from: 'mapcycle_default.txt' } });
      showToast('mapcycle.txt создан из mapcycle_default.txt', 'success');
      await loadConfigFiles('mapcycle.txt');
    } catch (err) {
      if (err.status !== 401) showToast(err.message, 'error');
    }
  }

  /* ============================================================
     PLUGINS
     ============================================================ */
  async function loadPlugins() {
    try {
      const data = await api('/api/plugins');
      applyPlugins(data);
      state.pluginsLoaded = true;
    } catch (err) {
      if (err.status !== 401) {
        showToast(err.message, 'error');
        $('#plugins-enabled').innerHTML = `<div class="empty-state"><span>${escapeHtml(err.message)}</span></div>`;
      }
    }
  }

  function applyPlugins(data) {
    const plugins = data.plugins || [];
    const enabled = plugins.filter((p) => p.enabled);
    const disabled = plugins.filter((p) => !p.enabled);
    $('#plugins-enabled-count').textContent = `${enabled.length} подключено`;
    $('#plugins-disabled-count').textContent = `${disabled.length} отключено`;
    $('#plugins-path').textContent = `Активные: ${data.customPath} · Отключённые: ${data.disabledPath}`;
    renderPluginList($('#plugins-enabled'), enabled, true);
    renderPluginList($('#plugins-disabled'), disabled, false);
  }

  function renderPluginList(root, list, enabled) {
    if (!list.length) {
      root.innerHTML = `<div class="empty-state"><svg><use href="#i-puzzle"/></svg><span>${enabled ? 'Нет активных плагинов.' : 'Нет отключённых плагинов.'}</span></div>`;
      return;
    }
    root.innerHTML = list.map((p) => `
      <div class="plugin-item ${p.enabled ? '' : 'disabled'}" data-name="${escapeHtml(p.name)}" data-enabled="${p.enabled}">
        <div class="plugin-icon">${p.type === 'vpk' ? 'VPK' : 'DIR'}</div>
        <div class="plugin-info">
          <div class="plugin-name" title="${escapeHtml(p.name)}">${escapeHtml(p.name)}</div>
          <div class="plugin-meta">${p.files} файл(ов) · ${escapeHtml(p.sizeText)}</div>
        </div>
        <div class="plugin-actions">
          <label class="switch" title="${p.enabled ? 'Отключить' : 'Включить'}">
            <input type="checkbox" data-plugin-toggle ${p.enabled ? 'checked' : ''}>
            <span class="track"></span>
          </label>
          <button class="icon-btn" data-plugin-remove title="Удалить (в корзину)"><svg><use href="#i-trash"/></svg></button>
        </div>
      </div>`).join('');
  }

  async function togglePlugin(item, checkbox) {
    const name = item.dataset.name;
    const enable = checkbox.checked;
    if (!enable) {
      const ok = await confirmAction({
        title: 'Отключить плагин?',
        message: `«${name}» будет перемещён в папку отключённых. Изменение применится после перезапуска сервера.`,
        confirmText: 'Отключить',
        danger: true,
      });
      if (!ok) {
        checkbox.checked = true;
        return;
      }
    }
    checkbox.disabled = true;
    try {
      const data = await api('/api/plugins/toggle', { method: 'POST', body: { name, enabled: enable } });
      applyPlugins(data);
      showToast(enable ? 'Плагин включён. Перезапустите сервер.' : 'Плагин отключён. Перезапустите сервер.', 'success', 5500);
    } catch (err) {
      checkbox.checked = !enable;
      if (err.status !== 401) showToast(err.message, 'error');
    } finally {
      checkbox.disabled = false;
    }
  }

  async function removePlugin(item) {
    const name = item.dataset.name;
    const enabled = item.dataset.enabled === 'true';
    const ok = await confirmAction({
      title: 'Удалить плагин?',
      message: `«${name}» будет перемещён в корзину панели (panel/data/trash), а не удалён безвозвратно.`,
      confirmText: 'Удалить',
      danger: true,
    });
    if (!ok) return;
    try {
      const data = await api('/api/plugins/remove', { method: 'POST', body: { name, enabled } });
      applyPlugins(data);
      showToast('Плагин перемещён в корзину', 'success');
    } catch (err) {
      if (err.status !== 401) showToast(err.message, 'error');
    }
  }

  async function uploadFile(file) {
    const name = file.name;
    const ext = name.split('.').pop().toLowerCase();
    if (!['zip', 'vpk'].includes(ext)) {
      showToast(`Файл ${name}: поддерживаются только .zip и .vpk`, 'error');
      return false;
    }
    if (state.meta?.maxUpload && file.size > state.meta.maxUpload) {
      showToast(`Файл ${name} больше 3 ГБ`, 'error');
      return false;
    }
    const progress = $('#upload-progress');
    const bar = $('#upload-bar');
    const percent = $('#upload-percent');
    const label = $('#upload-name');
    progress.classList.remove('hidden');
    label.textContent = name;
    bar.style.width = '0%';
    percent.textContent = '0%';

    return new Promise((resolve) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `/api/plugins/upload?filename=${encodeURIComponent(name)}`);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.upload.onprogress = (e) => {
        if (!e.lengthComputable) return;
        const p = Math.round((e.loaded / e.total) * 100);
        bar.style.width = `${p}%`;
        percent.textContent = `${p}%`;
      };
      xhr.onload = () => {
        let data = null;
        try { data = JSON.parse(xhr.responseText); } catch { /* ignore */ }
        if (xhr.status === 401) { showLogin(); resolve(false); return; }
        if (xhr.status >= 200 && xhr.status < 300 && data?.ok) {
          bar.style.width = '100%';
          percent.textContent = '100%';
          showToast(`Установлено: ${(data.installed || []).join(', ') || name}`, 'success', 5500);
          resolve(true);
        } else {
          showToast(data?.error || `Ошибка загрузки (${xhr.status})`, 'error', 7000);
          resolve(false);
        }
      };
      xhr.onerror = () => { showToast(`Не удалось загрузить ${name}`, 'error'); resolve(false); };
      xhr.send(file);
    });
  }

  async function uploadFiles(files) {
    let ok = false;
    for (const file of files) {
      // eslint-disable-next-line no-await-in-loop
      if (await uploadFile(file)) ok = true;
    }
    if (ok) {
      await loadPlugins();
      setTimeout(() => $('#upload-progress').classList.add('hidden'), 1500);
      $('#plugin-file').value = '';
    }
  }

  /* ============================================================
     MAPS
     ============================================================ */
  function renderMaps() {
    const root = $('#map-grid');
    if (!root) return;
    const maps = state.maps || [];
    const q = ($('#maps-search').value || '').trim().toLowerCase();
    const filter = $('#maps-filter').value || 'all';
    const current = state.status?.map;
    const running = Boolean(state.status?.running);

    const filtered = maps.filter((m) => {
      if (q && !m.name.toLowerCase().includes(q)) return false;
      if (filter === 'csso' && !m.csso) return false;
      if (filter === 'legacy' && !m.legacy) return false;
      if (['defuse', 'hostage', 'armsrace'].includes(filter) && m.kind !== filter) return false;
      return true;
    });

    $('#maps-count').textContent = `${filtered.length} из ${maps.length}`;
    if (!filtered.length) {
      root.innerHTML = `<div class="empty-state"><svg><use href="#i-map"/></svg><span>Карты не найдены.</span></div>`;
      return;
    }
    root.innerHTML = filtered.map((m) => {
      const isCurrent = m.name === current;
      const prefix = m.name.split('_')[0].toUpperCase();
      const tags = [];
      if (isCurrent) tags.push('<span class="badge accent">текущая</span>');
      if (m.csso) tags.push('<span class="badge">CS:SO</span>');
      if (m.legacy) tags.push('<span class="badge">legacy</span>');
      const kindLabel = { defuse: 'defuse', hostage: 'hostage', armsrace: 'arms race', other: '' }[m.kind];
      if (kindLabel) tags.push(`<span class="tag muted">${kindLabel}</span>`);
      return `<div class="map-card ${isCurrent ? 'current' : ''}">
        ${isCurrent ? '<span class="map-current-tag">LIVE</span>' : ''}
        <div class="map-top"><span class="map-prefix">${escapeHtml(prefix)}</span></div>
        <div class="map-name">${escapeHtml(m.name)}</div>
        <div class="map-tags">${tags.join('')}</div>
        <div class="map-actions">
          <button class="btn btn-small ${isCurrent ? 'btn-ghost' : 'btn-primary'}" data-map="${escapeHtml(m.name)}" ${isCurrent || !running ? 'disabled' : ''}>
            ${isCurrent ? 'Текущая карта' : !running ? 'Сервер выключен' : 'Сменить карту'}
          </button>
        </div>
      </div>`;
    }).join('');
  }

  async function refreshMaps() {
    try {
      const data = await api('/api/maps');
      state.maps = data.maps;
      renderMaps();
      showToast('Список карт обновлён', 'success');
    } catch (err) {
      if (err.status !== 401) showToast(err.message, 'error');
    }
  }

  /* ============================================================
     PANEL PAGE
     ============================================================ */
  async function loadPanelInfo() {
    try {
      const data = await api('/api/panel');
      const p = data.panel;
      $('#panel-url').textContent = location.origin;
      $('#panel-version').textContent = p.version;
      $('#panel-node').textContent = p.node;
      $('#panel-uptime').textContent = formatUptime(Date.now() - p.startedAt);
      $('#panel-game-dir').textContent = p.paths.game;
      $('#panel-data-dir').textContent = p.paths.data;
    } catch (err) {
      if (err.status !== 401) showToast(err.message, 'error');
    }
  }

  /* ============================================================
     NAVIGATION
     ============================================================ */
  function navigate(page, { push = true } = {}) {
    if (!PAGE_TITLES[page]) page = 'dashboard';
    if (state.page === 'server' && page !== 'server' && state.settingsDirty) {
      const ok = window.confirm('В настройках есть несохранённые изменения. Перейти и потерять их?');
      if (!ok) return;
      state.settingsDirty = false;
    }
    state.page = page;
    if (push) history.replaceState(null, '', `#${page}`);

    $$('.page').forEach((el) => el.classList.toggle('active', el.id === `page-${page}`));
    $$('.nav-item[data-page]').forEach((el) => el.classList.toggle('active', el.dataset.page === page));
    $('#page-title').textContent = PAGE_TITLES[page];
    closeSidebar();

    if (page === 'console') {
      state.unseen = 0;
      updateConsoleBadge();
      scrollConsole();
    }
    if (page === 'server' && !state.settingsLoaded) {
      state.settingsLoaded = true;
      loadSettings(state.settingsFile);
    }
    if (page === 'configs' && !state.files) loadConfigFiles();
    if (page === 'plugins') loadPlugins();
    if (page === 'maps') {
      if (!state.maps) refreshMaps();
      else renderMaps();
    }
    if (page === 'panel') loadPanelInfo();
    if (page === 'startup') {
      fillStartupFromOptions();
      refreshStatus(false);
    }
  }

  function openSidebar() {
    $('#sidebar').classList.add('open');
    $('#sidebar-overlay').classList.add('visible');
  }
  function closeSidebar() {
    $('#sidebar').classList.remove('open');
    $('#sidebar-overlay').classList.remove('visible');
  }

  /* ============================================================
     EVENT BINDING
     ============================================================ */
  function bindEvents() {
    // login
    $('#login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = $('#login-submit');
      const errEl = $('#login-error');
      errEl.classList.add('hidden');
      setLoading(btn, true);
      try {
        await api('/api/login', { method: 'POST', body: { password: $('#login-password').value } });
        $('#login-password').value = '';
        await enterApp();
        showToast('Добро пожаловать в панель', 'success');
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      } finally {
        setLoading(btn, false);
      }
    });
    $('#login-eye').addEventListener('click', () => {
      const input = $('#login-password');
      input.type = input.type === 'password' ? 'text' : 'password';
      input.focus();
    });

    // navigation
    document.addEventListener('click', (e) => {
      const nav = e.target.closest('[data-page]');
      if (nav && nav.dataset.page && PAGE_TITLES[nav.dataset.page]) {
        navigate(nav.dataset.page);
        return;
      }
      if (e.target.closest('#menu-toggle')) { openSidebar(); return; }
      if (e.target.closest('#sidebar-overlay')) { closeSidebar(); return; }

      const folderBtn = e.target.closest('[data-folder]');
      if (folderBtn) {
        api('/api/system/open-folder', { method: 'POST', body: { folder: folderBtn.dataset.folder } })
          .then(() => showToast('Папка открыта', 'success'))
          .catch((err) => { if (err.status !== 401) showToast(err.message, 'error'); });
        return;
      }

      const warningAction = e.target.closest('[data-warning-action]');
      if (warningAction) {
        const action = warningAction.dataset.warningAction;
        if (action === 'start-steam') startSteam(warningAction);
        else if (action === 'open-panel-settings') navigate('panel');
        return;
      }

      const steamBtn = e.target.closest('#info-steam-start');
      if (steamBtn) { startSteam(steamBtn); return; }

      const kickBtn = e.target.closest('[data-kick]');
      if (kickBtn) {
        const userId = Number.parseInt(kickBtn.dataset.kick, 10);
        const name = kickBtn.dataset.name || `#${userId}`;
        confirmAction({
          title: 'Кикнуть игрока?',
          message: `${name} будет отключён от сервера.`,
          confirmText: 'Кикнуть',
          danger: true,
        }).then(async (ok) => {
          if (!ok) return;
          try {
            await api('/api/player/kick', { method: 'POST', body: { userId, reason: 'Kicked by admin' } });
            showToast('Игрок кикнут', 'success');
            setTimeout(() => refreshStatus(true), 1000);
          } catch (err) {
            if (err.status !== 401) showToast(err.message, 'error');
          }
        });
        return;
      }

      const banBtn = e.target.closest('[data-ban]');
      if (banBtn) {
        const userId = Number.parseInt(banBtn.dataset.ban, 10);
        const name = banBtn.dataset.name || `#${userId}`;
        banDialog({ userId, name }).then(async (result) => {
          if (!result) return;
          try {
            await api('/api/player/ban', {
              method: 'POST',
              body: { userId, minutes: result.minutes, reason: result.reason },
            });
            showToast('Игрок забанен', 'success');
            setTimeout(() => refreshStatus(true), 1000);
          } catch (err) {
            if (err.status !== 401) showToast(err.message, 'error');
          }
        });
        return;
      }

      const mapBtn = e.target.closest('[data-map]');
      if (mapBtn && !mapBtn.disabled) {
        const map = mapBtn.dataset.map;
        confirmAction({
          title: 'Сменить карту?',
          message: `Сервер перейдёт на ${map}. Текущий матч будет прерван.`,
          confirmText: 'Сменить',
          danger: false,
        }).then((ok) => { if (ok) changeMap(map); });
        return;
      }

      const quickMapLink = e.target.closest('[data-cmd]');
      if (quickMapLink) {
        const cmd = quickMapLink.dataset.cmd;
        navigate('console');
        $('#console-input').value = cmd;
        $('#console-input').focus();
        return;
      }
    });

    // top actions
    $('#refresh-status').addEventListener('click', () => refreshStatus(true));
    $('#logout-btn').addEventListener('click', logout);
    $('#panel-logout').addEventListener('click', logout);

    // server action buttons
    $('#btn-start').addEventListener('click', (e) => serverAction('start', e.currentTarget));
    $('#btn-stop').addEventListener('click', (e) => serverAction('stop', e.currentTarget, {
      title: 'Остановить сервер?',
      message: 'Все игроки будут отключены. Сервер можно будет запустить снова в любой момент.',
      confirmText: 'Остановить',
      danger: true,
    }));
    $('#btn-restart').addEventListener('click', (e) => serverAction('restart', e.currentTarget, {
      title: 'Перезапустить сервер?',
      message: 'Все игроки будут отключены, сервер запустится заново.',
      confirmText: 'Перезапустить',
      danger: true,
    }));
    $('#startup-start').addEventListener('click', (e) => serverAction('start', e.currentTarget));
    $('#startup-stop').addEventListener('click', (e) => serverAction('stop', e.currentTarget, {
      title: 'Остановить сервер?',
      message: 'Все игроки будут отключены.',
      confirmText: 'Остановить',
      danger: true,
    }));
    $('#startup-restart').addEventListener('click', (e) => serverAction('restart', e.currentTarget, {
      title: 'Перезапустить сервер?',
      message: 'Все игроки будут отключены, сервер запустится заново.',
      confirmText: 'Перезапустить',
      danger: true,
    }));
    $('#quick-restart-panel').addEventListener('click', (e) => serverAction('restart', e.currentTarget, {
      title: 'Перезапустить сервер?',
      message: 'Все игроки будут отключены.',
      confirmText: 'Перезапустить',
      danger: true,
    }));
    $('#quick-console').addEventListener('click', () => navigate('console'));
    $('#players-refresh').addEventListener('click', async (e) => {
      setLoading(e.currentTarget, true);
      await refreshStatus(true);
      setLoading(e.currentTarget, false);
    });

    // quick actions
    $('#quick-map-btn').addEventListener('click', () => changeMap($('#quick-map').value));
    $('#quick-say-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = $('#quick-say-input');
      const message = input.value.trim();
      if (!message) return;
      try {
        await api('/api/server/say', { method: 'POST', body: { message } });
        input.value = '';
        showToast('Сообщение отправлено', 'success');
      } catch (err) {
        if (err.status !== 401) showToast(err.message, 'error');
      }
    });

    // console
    $('#console-form').addEventListener('submit', (e) => {
      e.preventDefault();
      runConsoleCommand($('#console-input').value);
    });
    $('#console-input').addEventListener('keydown', (e) => {
      const hist = getHistory();
      if (e.key === 'ArrowUp' && hist.length) {
        e.preventDefault();
        historyIndex = Math.min(hist.length - 1, historyIndex + 1);
        $('#console-input').value = hist[historyIndex] || '';
      } else if (e.key === 'ArrowDown' && hist.length) {
        e.preventDefault();
        historyIndex = Math.max(-1, historyIndex - 1);
        $('#console-input').value = historyIndex >= 0 ? hist[historyIndex] : '';
      }
    });
    $('#console-autoscroll').addEventListener('change', (e) => {
      state.consoleAutoScroll = e.target.checked;
      if (state.consoleAutoScroll) scrollConsole();
    });
    $('#console-clear').addEventListener('click', () => {
      $('#console-output').innerHTML = '';
      state.unseen = 0;
      updateConsoleBadge();
    });

    // startup form
    $$('#page-startup .input, #page-startup input[type="checkbox"]').forEach((el) => {
      el.addEventListener('input', () => {
        updateLaunchPreview();
        updateMaxplayersHint();
        const stateEl = $('#startup-save-state');
        stateEl.textContent = 'Есть несохранённые изменения';
        stateEl.className = 'save-state dirty';
      });
      el.addEventListener('change', () => {
        updateLaunchPreview();
        const stateEl = $('#startup-save-state');
        stateEl.textContent = 'Есть несохранённые изменения';
        stateEl.className = 'save-state dirty';
      });
    });
    $('#opt-gametype').addEventListener('change', () => {
      fillGamemodeSelect(null);
      updateLaunchPreview();
    });
    $('#opt-gamemode').addEventListener('change', () => {
      updateMaxplayersHint();
      updateLaunchPreview();
    });
    $('#rcon-generate').addEventListener('click', () => {
      const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
      let out = '';
      const bytes = new Uint8Array(14);
      crypto.getRandomValues(bytes);
      for (const b of bytes) out += alphabet[b % alphabet.length];
      $('#opt-rcon').value = out;
      updateLaunchPreview();
      showToast('Новый пароль RCON сгенерирован. Не забудьте сохранить.', 'info');
    });
    $('#rcon-copy').addEventListener('click', () => copyText($('#opt-rcon').value));
    $('#startup-save').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      setLoading(btn, true);
      try {
        await saveStartup();
      } catch (err) {
        if (err.status !== 401) showToast(err.message, 'error', 6000);
      } finally {
        setLoading(btn, false);
      }
    });
    $('#startup-save-start').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      setLoading(btn, true);
      try {
        await saveStartup({ quiet: true });
        if (state.status?.running) {
          const ok = await confirmAction({
            title: 'Перезапустить сервер?',
            message: 'Параметры сохранены. Для применения нужен перезапуск. Перезапустить сейчас?',
            confirmText: 'Перезапустить',
            danger: true,
          });
          if (ok) await serverAction('restart', null);
        } else {
          await serverAction('start', null);
        }
      } catch (err) {
        if (err.status !== 401) showToast(err.message, 'error', 6000);
      } finally {
        setLoading(btn, false);
      }
    });
    $('#startup-steam').addEventListener('click', (e) => startSteam(e.currentTarget));

    // settings
    $('#settings-file').addEventListener('change', async (e) => {
      const next = e.target.value;
      if (state.settingsDirty) {
        const ok = await confirmAction({
          title: 'Несохранённые изменения',
          message: 'Переключиться на другой файл и потерять изменения?',
          confirmText: 'Переключиться',
          danger: true,
        });
        if (!ok) { e.target.value = state.settingsFile; return; }
      }
      state.settingsDirty = false;
      loadSettings(next).catch((err) => { if (err.status !== 401) showToast(err.message, 'error'); });
    });
    $('#settings-tabs').addEventListener('click', (e) => {
      const tab = e.target.closest('.tab');
      if (tab) setSettingsTab(tab.dataset.tab);
    });
    $('#settings-form').addEventListener('input', (e) => {
      if (e.target.matches('[data-key]')) {
        markDirty(e.target);
        markSettingsDirty();
      }
    });
    $('#settings-form').addEventListener('change', (e) => {
      if (e.target.matches('[data-key]')) {
        markDirty(e.target);
        markSettingsDirty();
      }
    });
    $('#settings-raw-text').addEventListener('input', markSettingsDirty);
    $('#settings-save').addEventListener('click', saveSettings);
    $('#settings-exec').addEventListener('click', execSettings);
    $('#settings-reload').addEventListener('click', async () => {
      if (state.settingsDirty) {
        const ok = await confirmAction({
          title: 'Сбросить изменения?',
          message: 'Несохранённые изменения будут потеряны.',
          confirmText: 'Сбросить',
          danger: true,
        });
        if (!ok) return;
      }
      state.settingsDirty = false;
      loadSettings(state.settingsFile).catch((err) => { if (err.status !== 401) showToast(err.message, 'error'); });
    });

    // configs
    $('#file-list').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-file]');
      if (btn) loadFileContent(btn.dataset.file);
    });
    $('#file-editor').addEventListener('input', () => {
      state.fileDirty = true;
      $('#editor-state').textContent = 'Не сохранено';
      $('#editor-state').className = 'save-state dirty';
    });
    $('#editor-save').addEventListener('click', saveFileContent);
    $('#editor-reload').addEventListener('click', () => {
      if (state.fileCurrent) loadFileContent(state.fileCurrent);
    });
    $('#editor-download').addEventListener('click', () => {
      if (!state.fileCurrent) return;
      const blob = new Blob([$('#file-editor').value], { type: 'text/plain;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = state.fileCurrent;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 3000);
    });
    $('#configs-refresh').addEventListener('click', () => loadConfigFiles(state.fileCurrent));
    $('#configs-new-mapcycle').addEventListener('click', createMapcycle);

    // plugins
    $('#plugins-refresh').addEventListener('click', loadPlugins);
    $('#plugins-restart').addEventListener('click', (e) => serverAction('restart', e.currentTarget, {
      title: 'Перезапустить сервер?',
      message: 'Плагины применяются только после перезапуска. Перезапустить сейчас?',
      confirmText: 'Перезапустить',
      danger: true,
    }));
    $('#plugin-file').addEventListener('change', (e) => {
      if (e.target.files?.length) uploadFiles(Array.from(e.target.files));
    });
    const dropzone = $('#plugin-dropzone');
    dropzone.addEventListener('click', () => $('#plugin-file').click());
    ['dragenter', 'dragover'].forEach((ev) => dropzone.addEventListener(ev, (e) => {
      e.preventDefault();
      dropzone.classList.add('drag');
    }));
    ['dragleave', 'drop'].forEach((ev) => dropzone.addEventListener(ev, (e) => {
      e.preventDefault();
      dropzone.classList.remove('drag');
    }));
    dropzone.addEventListener('drop', (e) => {
      const files = Array.from(e.dataTransfer?.files || []);
      if (files.length) uploadFiles(files);
    });
    $('#plugins-enabled').addEventListener('change', (e) => {
      const checkbox = e.target.closest('[data-plugin-toggle]');
      if (!checkbox) return;
      const item = checkbox.closest('.plugin-item');
      if (item) togglePlugin(item, checkbox);
    });
    $('#plugins-disabled').addEventListener('change', (e) => {
      const checkbox = e.target.closest('[data-plugin-toggle]');
      if (!checkbox) return;
      const item = checkbox.closest('.plugin-item');
      if (item) togglePlugin(item, checkbox);
    });
    $('#plugins-enabled').addEventListener('click', (e) => {
      const remove = e.target.closest('[data-plugin-remove]');
      if (!remove) return;
      const item = remove.closest('.plugin-item');
      if (item) removePlugin(item);
    });
    $('#plugins-disabled').addEventListener('click', (e) => {
      const remove = e.target.closest('[data-plugin-remove]');
      if (!remove) return;
      const item = remove.closest('.plugin-item');
      if (item) removePlugin(item);
    });

    // maps
    $('#maps-search').addEventListener('input', renderMaps);
    $('#maps-filter').addEventListener('change', renderMaps);
    $('#maps-refresh').addEventListener('click', refreshMaps);

    // panel password
    $('#password-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const current = $('#pw-current').value;
      const next = $('#pw-next').value;
      const confirm = $('#pw-confirm').value;
      if (next !== confirm) { showToast('Пароли не совпадают', 'error'); return; }
      if (next.length < 6) { showToast('Минимум 6 символов', 'error'); return; }
      const btn = e.target.querySelector('button[type="submit"]');
      setLoading(btn, true);
      try {
        await api('/api/panel/password', { method: 'POST', body: { current, next } });
        e.target.reset();
        showToast('Пароль панели изменён', 'success');
      } catch (err) {
        if (err.status !== 401) showToast(err.message, 'error', 6000);
      } finally {
        setLoading(btn, false);
      }
    });

    window.addEventListener('hashchange', () => {
      const page = location.hash.replace('#', '');
      if (PAGE_TITLES[page] && page !== state.page) navigate(page, { push: false });
    });
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      showToast('Скопировано в буфер обмена', 'success');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); showToast('Скопировано', 'success'); } catch { showToast('Не удалось скопировать', 'error'); }
      ta.remove();
    }
  }

  /* ============================================================
     BOOT
     ============================================================ */
  async function boot() {
    bindEvents();
    await checkSession();
  }

  boot();
})();
