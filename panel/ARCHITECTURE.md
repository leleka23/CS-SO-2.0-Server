# CS:SO 2.0 Server Panel — техническая документация

Внутренний документ для разработчиков и ИИ-агентов: как устроена панель, где что лежит,
что можно перемещать и менять, а что сломается. Пользовательская инструкция — в
[`README.md`](README.md).

---

## 1. Кратко

| Параметр | Значение |
|---|---|
| Назначение | Локальная веб-панель управления выделенным сервером Source Offensive (CS:SO 2.0) |
| Версия панели | `1.0.0` (`PANEL_VERSION` в `panel/lib/manager.js`) |
| Стек | Чистый Node.js (`http`, `fs`, `dgram`, `crypto`, `child_process`), без npm-зависимостей |
| Node.js | Требуется 18+; проверено на 26.8.1. В `panel/package.json` нет `dependencies` |
| ОС | Только Windows: используются `tasklist`, `taskkill`, `netstat`, `reg`, `powershell`, `explorer` |
| Адрес панели | `http://127.0.0.1:28100` (по умолчанию; `bind`/`port` в `panel/data/config.json`) |
| Пароль панели | По умолчанию `admin` (scrypt-хэш в `panel/data/config.json`) |
| Запуск | `Panel.bat` в корне дистрибутива или `node panel\server.js --open` |
| Игра | Папка `csso` рядом с панелью; exe `cssods_win64.exe` / `cssods_win32.exe` в корне |
| Сервер по умолчанию | порт `27015` UDP, карта `de_dust2_go`, Classic / Casual, 16 игроков, тикрейт 66 |
| Репозиторий | Проект не является git-репозиторием |
| Тесты | Автоматических тестов в проекте нет; проверялось `node --check`, API-скриптом и mock-RCON (скрипты были во временной папке и удалены) |

**Важно про запуск сервера:** `cssods_win64.exe` — GUI-приложение (нет stdout), консоль
пишется в `csso/qconsole.log` благодаря `-condebug`. Этому билду нужен **запущенный Steam**:
без него процесс висит на заставке, не открывает UDP-порт и не пишет лог. Проверить реальный
запуск без Steam невозможно.

---

## 2. Структура файлов

```text
<папка сервера>\
├─ Panel.bat                     запуск панели (chcp 65001, проверка node, node panel\server.js --open)
├─ cssods_win64.exe              exe сервера (и cssods_win32.exe) — должны лежать в корне
├─ csso\                         папка игры (передаётся как -game csso)
│  ├─ cfg\                       конфиги (*.cfg, *.txt, *.scr); сюда панель пишет server.cfg и gamemode_*_server.cfg
│  ├─ custom\                    плагины: папки и *.vpk (например [Taunts] Fortnite Emotes, [VScripts] Base, readme.txt)
│  ├─ maps\                      карты *.bsp (56 шт.)
│  ├─ gamemodes.txt              описание типов/режимов игры (справочно; см. §10 про custom)
│  ├─ qconsole.log / console.log лог сервера (появляется после запуска с -condebug), читается панелью
│  └─ ...                        остальные файлы игры панель не трогает
└─ panel\
   ├─ package.json               имя/версия/engines; скрипт "start": "node server.js --open"
   ├─ README.md                  пользовательская документация
   ├─ ARCHITECTURE.md            этот файл
   ├─ server.js                  HTTP-сервер, статика, API, авторизация, SSE, загрузка файлов
   ├─ lib\
   │  ├─ manager.js              вся бизнес-логика (ServerManager): процессы, статус, RCON, cfg, плагины, карты, опции
   │  ├─ store.js                Store: config.json, state.json, хэш пароля, сессии
   │  ├─ rcon.js                 UDP-клиент Source RCON (RconClient, RconError, encodePacket, decodePacket)
   │  ├─ cfg.js                  парсер/обновление .cfg (parseCfg, updateCfgText, defaultServerCfg, allowedServerCfgFiles)
   │  ├─ win.js                  обёртки Windows (tasklist, netstat, PowerShell, Steam, ZIP, kill, openFolder)
   │  └─ utils.js                файловые/лог-утилиты (atomic write, tailLines, randomId, randomPassword, ...)
   ├─ public\
   │  ├─ index.html              весь UI одной страницей (8 разделов, логин, SVG-спрайт)
   │  ├─ css\style.css           тёмная тема, адаптив (брейкпоинты 1180/900/640/460 px)
   │  ├─ js\app.js               весь фронтенд (IIFE, без сборки)
   │  └─ favicon.svg
   └─ data\                      создаётся при первом запуске (см. §6)
      ├─ config.json             настройки панели, хэш пароля, параметры запуска
      ├─ state.json              { lastStart } — время последнего запуска сервера (может отсутствовать)
      ├─ panel.log (+ .1)        журнал действий панели, UTF-8; ротация при > 2 МБ
      ├─ backups\                резервные копии конфигов (до 15 на файл)
      ├─ disabled\               отключённые плагины (перемещены из csso\custom)
      ├─ trash\                  удалённые плагины: <имя>.<YYYYMMDD-HHMMSS>
      └─ tmp\                    временные файлы загрузок и распаковки
```

Все пути вычисляются относительно кода, **абсолютных путей в коде и конфигах нет**:

- `ROOT = path.resolve(panel/lib, '..', '..')` — корень дистрибутива (`manager.js`).
- `GAME_DIR = ROOT/csso`, `CFG_DIR = csso/cfg`, `CUSTOM_DIR = csso/custom`, `MAPS_DIR = csso/maps`.
- `DATA_DIR = path.resolve(panel/lib, '..', 'data')` (`manager.js` и `store.js`).
- `PUBLIC_DIR = panel/public` (`server.js`).

---

## 3. Запуск панели и инициализация

`Panel.bat`:
1. `chcp 65001` (кириллица в консоли), `cd /d "%~dp0"`.
2. Проверяет `where node`; если нет — сообщение и `pause`.
3. `node "panel\server.js" --open`; при ошибке — `pause`.

`node panel/server.js [--open]`:
1. `new Store()` — читает/создаёт `panel/data/config.json`; сессии в памяти (`Map`).
2. `new ServerManager(store)` — создаёт папки `panel/data/{disabled,trash,tmp,backups}` и `csso/custom` при отсутствии.
3. `manager.init()`:
   - `ensureServerCfg()` — если `csso/cfg/server.cfg` нет, создаёт шаблон `defaultServerCfg(options.rconPassword)` (UTF-8, CRLF) и пишет в лог «Создан cfg/server.cfg…»;
   - `_syncRconPasswordFromCfg()` — читает `rcon_password` из `server.cfg`; если он валиден (`^[\x21-\x7e]{4,64}$`) и отличается от `options.rconPassword`, обновляет опцию и пишет в лог;
   - `_loadInitialLog()` — находит лог сервера (см. §4.5), читает последние 400 строк (до 768 КБ) в кольцевой буфер как `src: 'server'`, ставит offset в конец файла;
   - запускает таймер `_tickLog()` каждые 700 мс (чтение новых строк лога);
   - пишет в лог «Панель управления CS:SO запущена».
4. HTTP-сервер слушает `store.config.port` на `store.config.bind` (`127.0.0.1:28100`).
5. При `--open` запускает `cmd.exe /c start "" http://127.0.0.1:28100` (detached).
6. Выводит в консоль баннер: адрес, путь к игре, предупреждение о стандартном пароле (если он `admin`).

Остановка панели (`Ctrl+C` / SIGINT): `manager.shutdown()` (очищает таймер, RCON, SSE-подписчиков) и выход.
**Панель не останавливает сервер при своём закрытии** — сервер запускается отдельным detached-процессом.

---

## 4. Backend

### 4.1. `panel/server.js`

- Константы: `SESSION_COOKIE = 'csso_panel_session'`, `JSON_LIMIT = 2 МБ`, `MIME` для статики.
- `Store` и `ServerManager` создаются один раз при старте (синглтоны модуля).
- **Статика** (`serveStatic`) — только 4 жёстко заданных маршрута:
  - `/` или `/index.html` → `public/index.html`
  - `/style.css` → `public/css/style.css`
  - `/app.js` → `public/js/app.js`
  - `/favicon.svg` → `public/favicon.svg`
  - Всё остальное (не `/api/...`) → `404 Not found`. `Cache-Control: no-store`.
- **Заголовки безопасности** на все ответы: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
  `Referrer-Policy: no-referrer`, CSP: `default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'`.
- **Авторизация**:
  - `GET /api/session` и `POST /api/login` — публичные; все остальные `/api/*` требуют валидную сессию (cookie `csso_panel_session`), иначе `401 {ok:false,error:'Требуется авторизация'}`.
  - Cookie: `csso_panel_session=<64 hex>; Path=/; HttpOnly; SameSite=Strict; Max-Age=604800` (7 дней; без `Secure` — панель работает по HTTP). При выходе ставится `Max-Age=0`.
  - Логин: `readJsonBody(req, 64 КБ)`; при неверном пароле — счётчик неудач по IP (`req.socket.remoteAddress`), задержка 250 мс, ответ `401`. После 20 неудач за 10 минут — `429` на 10 минут. Успешный вход сбрасывает счётчик.
  - `checkOrigin`: для не-GET/HEAD запросов к `/api/*`, если заголовок `Origin` присутствует, его `host` должен совпадать с `Host`, иначе `403`.
- **Тело JSON**: `readJsonBody(req, limit)` — пустое тело → `{}`; > limit → `413`; невалидный JSON → `400`. Лимит 2 МБ (для логина 64 КБ).
- **Загрузка плагинов** (`handleUpload`, `POST /api/plugins/upload?filename=...`):
  - проверяет расширение `.zip`/`.vpk` (иначе 400), `Content-Length` > `MAX_UPLOAD` (3 ГБ) → 413;
  - потоково пишет тело в `panel/data/tmp/upload-<ts>-<rand>.<ext>`; при превышении 3 ГБ или пустом файле — удаляет и отвечает `413`/`400`;
  - вызывает `manager.installUpload(tmp, filename)`; в `catch` удаляет tmp и отдаёт `err.statusCode || 500`.
- **SSE** `GET /api/events`: заголовки `text/event-stream`, `no-store`, `no-transform`, `Connection: keep-alive`, `X-Accel-Buffering: no`; при подключении `retry: 3000` и `: connected`; на каждую запись лога — `id: <id>\ndata: <json>\n\n`; heartbeat `: ping` каждые 20 с; при `req.close` — отписка и очистка таймера.
- **Обработка ошибок API**: `status = err.statusCode || (err.code==='BAD_PASSWORD' ? 401 : err.code==='WEAK_PASSWORD' ? 400 : 500)`; при `>=500` пишет `console.error('[api]', err)`; ответ `{ok:false,error,code?}`. Хелпер `fail(message, status=400, code)` в `manager.js`.
- `server.headersTimeout = 60s`, `server.requestTimeout = 30 мин` (чтобы большие загрузки не рвались).
- `SIGINT`/`SIGTERM` → `manager.shutdown()`; `uncaughtException`/`unhandledRejection` только логируются.
- Ошибка `EADDRINUSE` — сообщение про занятый порт и `exit(1)`.

### 4.2. `panel/lib/manager.js` — `ServerManager`

Константы модуля:

| Константа | Значение |
|---|---|
| `ROOT/GAME_DIR/CFG_DIR/CUSTOM_DIR/MAPS_DIR` | см. §2 |
| `DATA_DIR`, `DISABLED_DIR`, `TRASH_DIR`, `TMP_DIR`, `BACKUP_DIR`, `PANEL_LOG` | `panel/data/...` |
| `DEDICATED_EXES` | `['cssods_win64.exe', 'cssods_win32.exe']` |
| `PANEL_VERSION` | `'1.0.0'` |
| `MAX_UPLOAD` | `3 * 1024^3` (3 ГБ) |

#### Режимы игры (`GAME_MODES`)

| id типа | label | typeIndex | Режим (id) | label | modeIndex | Реком. слоты |
|---|---|---:|---|---|---:|---:|
| `classic` | Classic | 0 | `casual` | Casual | 0 | 20 |
| | | | `competitive` | Competitive | 1 | 10 |
| | | | `competitive2v2` | Competitive 2v2 | 2 | 4 |
| `gungame` | Gun Game | 1 | `armsrace` | Arms Race | 0 | 10 |
| | | | `demolition` | Demolition | 1 | 10 |
| | | | `deathmatch` | Deathmatch | 2 | 16 |
| `training` | Training | 2 | `training` | Training | 0 | 1 |
| `custom` | Custom | 3 | `custom` | Custom | 0 | 20 |

`findGameMode(typeId, modeId)` возвращает `{type, mode}` или `null`.

#### Формирование команды запуска (`_buildArgs`)

```text
<exe> -game csso [-insecure] -port <serverPort> -condebug [-tickrate <tickrate>] [extraArgs...]
      +game_type <typeIndex> +game_mode <modeIndex> +maxplayers <N> +rcon_password <P> +map <M>
```

- `-insecure` добавляется, только если `options.insecure === true` (по умолчанию да, обязательно для CS:SO).
- `-tickrate` — если `tickrate` не 0.
- `extraArgs` режется до 500 символов при сохранении и разбивается `splitArgs` (поддерживает `"..."` и `'...'`).
- `getLaunchPreview()` возвращает строку `<exe> <args...>`.

#### Процессы и статус

- `_dedicatedNames()` = `DEDICATED_EXES` ∪ `[options.exe]`; сравнение имён без учёта регистра.
- `win.listProcesses()` — `tasklist /FO CSV /NH`; парсинг CSV-строк (`parseCsvLine`).
- `getStatus(force)` — кэш 700 мс (`statusCache`). Возвращает объект:

```js
{
  running: boolean,                      // найден любой процесс из _dedicatedNames()
  processes: [{ name, pid, memory }],    // только процессы сервера
  startedAt: number|null,                // мс; из store.state.lastStart или PowerShell StartTime
  uptimeMs: number,
  portListening: boolean,                // netstat UDP: порт слушает PID одного из процессов сервера
  rcon: { online: true, hostname, map, players, maxplayers, bots, version, secure, playerList, error: null }
        | { online: false, hostname:'', map:'', players:0, maxplayers:0, playerList:[], error, code },
  steam: { running, pid, installed, path },  // путь ищется в реестре/Program Files/<cwd>, кэш 60 с
  options: {...},                        // store.options
  serverCfgExists: boolean,
  logFile: 'csso\\qconsole.log'|null,    // относительный путь от ROOT
  warnings: [{ severity:'warn'|'error'|'info', code, text, action }],
  panel: { version, node, startedAt, bind, port },
  map: string,                           // из RCON status, иначе options.map
  hostname: string,                      // из RCON status, иначе ''
}
```

- `rcon`-статус: `getRconStatus(force)` — кэш 2500 мс, команда `status` с таймаутом 2500 мс, парсинг `parseStatusText`.
  `parseStatusText` понимает форматы `players : 1 humans, 0 bots (16/0 max)`, `players : 3 (16 max)`, строки игроков
  `# userid "name" uniqueid connected ping loss state [rate] [address]` (имена в кавычках и без); поля:
  `hostname, map, players, maxplayers, bots, version, secure, playerList[{userId,name,uniqueId,connected,ping,loss,state,rate,address}]`.
- `startedAt`: если сервер запущен и в `state.json` есть `lastStart` — берётся он; иначе один раз запрашивается реальное время старта процесса через PowerShell (`Get-Process -Id <pid>` → `.StartTime`) и сохраняется в `state.json`. При остановке `lastStart` сбрасывается в `null`.
- Предупреждения (`warnings`) в `getStatus`:
  - `steam` — Steam не запущен (`action: 'start-steam'`, если установлен);
  - `default-password` — пароль панели всё ещё `admin` (показывается всегда, даже при выключенном сервере);
  - `bind` — `bind` не из `127.0.0.1`/`::1`/`localhost`;
  - `not-listening` — сервер запущен, uptime > 15 с, порт не слушается, RCON не онлайн;
  - `rcon` — порт слушается, но RCON не отвечает;
  - `no-cfg` — нет `server.cfg` (появится после `ensureServerCfg` при старте сервера).

#### Запуск / остановка / перезапуск

- `start()`:
  1. Проверяет, что процессы сервера уже не запущены (иначе `409 «Сервер уже запущен (PID …)»`).
  2. Валидирует `exe` (только из `DEDICATED_EXES`), наличие `<ROOT>/<exe>`, карту в `csso/maps`, порт 1–65535, игроков 1–64.
  3. `ensureServerCfg()`; `win.launchDetached(exePath, args, ROOT)` — `spawn(..., { detached: true, stdio: 'ignore', windowsHide: false })` + `unref()`.
  4. Логирует команду запуска и PID лаунчера; ждёт появления процесса до 12 с (`waitForProcess`, опрос `tasklist` каждые 450 мс).
  5. Сбрасывает RCON-клиент и кэш статуса; если процесс найден — `setState({ lastStart: Date.now() })` и возвращает `{ ok:true, detected:true, processes, command }`; иначе `{ ok:true, detected:false, ... }` (не ошибка — процесс мог не успеть или зависнуть).
- `stop()`:
  1. Если процессов нет — `setState({lastStart:null})`, сброс RCON, `{ ok:true, stopped:true, alreadyStopped:true }`.
  2. Решает, слать ли RCON `quit`: если `lastStatus?.rcon?.online`; если `lastStatus` ещё не было — проверяет, слушает ли UDP-порт `serverPort` PID одного из процессов сервера. `quit` с таймаутом 2000 мс, ошибки игнорируются.
  3. До 5 с ждёт завершения процессов (опрос каждые 450 мс); оставшиеся убивает `taskkill /PID <pid> /T /F` (`killPids`), затем пауза 800 мс.
  4. Сбрасывает `lastStart`, RCON, кэш статуса; проверяет, что процессов не осталось (иначе `500 «Не удалось остановить сервер…»`). Возвращает `{ ok:true, stopped:true }`.
- `restart()` = `stop()` → пауза 900 мс → `start()`.

> Нюанс: `stop()` ориентируется на `lastStatus.rcon.online`; если статус устарел (сервер только что запущен/уже упал), возможен пропуск `quit` и принудительное завершение через 5 с. Это допустимо, данные не теряются.

#### RCON-команды и действия

- `command(command)`: если `lastStatus` не running — быстрая проверка процессов (иначе `409 «Сервер не запущен»`); команда очищается от `\r\n`, max 2000 символов; логируется `> cmd` (`src: 'cmd'`), выполняется `RconClient.exec(cmd, { timeout: 6000 })`, логируется ответ (`src: 'rcon'`), сбрасываются кэши RCON/статуса, возвращает `{ response }`.
- `say(message)`: очистка от кавычек/переводов строк, обрезка до 240 символов, `say "<text>"`.
- `changeMap(map)`: проверка карты, `changelevel <map>`.
- `kick(userId, reason)`: `kickid <id> "<reason>"` (reason до 120 символов).
- `ban(userId, minutes = 0, reason)`: `banid <mins> <id> kick "<reason>"` (minutes 0–525600).
- `execCfg(name)`: разрешены файлы из `allowedServerCfgFiles()` или любой `^[\w.-]+\.cfg$`; команда `exec <name>`.

#### RCON-клиент в менеджере

- Один `RconClient` на пару `serverPort:rconPassword`; при смене ключа или после start/stop/смены пароля — `_resetRcon()`.
- `host: '127.0.0.1'`, `timeout: 3000`, `quiet: 200`.
- Ошибки RCON (`RconError`) не имеют `statusCode` → HTTP 500 с `code` (`RCON_TIMEOUT`, `RCON_AUTH_FAILED`, `RCON_AUTH_TIMEOUT`, `RCON_SEND`, …).

#### Журнал и консоль сервера

- `pushLog(src, text)`: `src` ∈ `panel` | `server` | `cmd` | `rcon`; текст очищается от управляющих символов (`sanitizeLogText`), режется по строкам (каждая строка — отдельная запись, максимум 8000 символов); хранится в кольцевом буфере `logRing` (2500 записей, возрастающие `id`, `t`, `src`, `text`); рассылается SSE-подписчикам; **каждая** запись (включая `server`) пишется в `panel/data/panel.log` в формате `<ISO время> [<src>] <text>\n` (UTF-8; при размере > 2 МБ файл переименовывается в `panel.log.1`, старая `.1` перезаписывается).
- `getLogs(afterId, limit)`: `limit` 1–2000 (по умолчанию 300); `afterId > 0` — только записи с `id > afterId` (последние `limit`), иначе последние `limit` из кольца. Возвращает `{ lines, lastId }`.
- Чтение лога сервера (`_pickLogFile`, `_tickLog`):
  - кандидаты в порядке приоритета: `csso/qconsole.log`, `csso/console.log`, `<ROOT>/qconsole.log`, `<ROOT>/console.log`; берётся первый существующий;
  - `_loadInitialLog()` читает хвост (последние 400 строк, до 768 КБ) при старте панели;
  - таймер 700 мс читает новые байты (до 512 КБ за тик), склеивает с недописанной строкой (`partial`), если файл уменьшился — сбрасывает offset и пишет «— лог сервера был очищен —»; при смене файла — «— подключён лог <имя> —»;
  - пустые строки игнорируются; всё читается как UTF-8.
- `sanitizeLogText`: `\r` убирается, управляющие символы (кроме `\n`) удаляются, обрезка до 8000 символов.

#### `server.cfg` и переопределения режимов

- `allowedServerCfgFiles()` (`cfg.js`):
  `server.cfg`, `gamemode_casual_server.cfg`, `gamemode_competitive_server.cfg`, `gamemode_competitive2v2_server.cfg`,
  `gamemode_armsrace_server.cfg`, `gamemode_demolition_server.cfg`, `gamemode_deathmatch_server.cfg`, `gamemode_training_server.cfg`.
  **`gamemode_custom_server.cfg` намеренно исключён**: в `csso/gamemodes.txt` для custom нет строки `execifexists`, файл движком не выполняется. Он также скрыт в выпадающем списке UI (`fillFileSelect` пропускает `mode.id === 'custom'`).
- `getServerConfig(file)`: проверяет allowlist; возвращает `{ file, exists, raw, values, path:'csso/cfg/<file>', size, mtime, isOverride: file !== 'server.cfg', modeId }`.
- `saveServerConfig(file, { changes, raw })`:
  - `raw` (строка) — файл перезаписывается целиком как есть;
  - иначе берётся текущее содержимое (или шаблон: `defaultServerCfg` для `server.cfg`, либо заголовок-комментарий `// Переопределения режима <modeId> …` для `gamemode_*`), затем `cfgTools.updateCfgText(base, changes)`;
  - запись через `_writeCfgText`: бэкап → атомарная запись (tmp + rename) → если файл `server.cfg`, парсится `rcon_password` и при отличии вызывается `_applyRconPasswordChange(newPassword)`.
- `updateCfgText` сохраняет комментарии, отступы, перевод строки (CRLF/LF), обновляет **все** вхождения ключа (включая строки с `//`-комментарием в конце — комментарий сохраняется), отсутствующие ключи дописывает в конец под заголовком `// ==== Параметры, добавленные панелью управления ====`; значения нормализуются `formatValue`: boolean → `1`/`0`, пустое → `""`, простое `[A-Za-z0-9_.:+\-/]+` без кавычек, иначе в кавычках (внутренние `"` заменяются на `'`).
- `_applyRconPasswordChange(newPassword)`: если сервер запущен (`lastStatus.running`) — пробует `rcon_password "<new>"` (таймаут 2000); обновляет `store.options.rconPassword`; сбрасывает RCON-клиент; логирует, применён ли пароль сразу.
- `defaultServerCfg(rconPassword, hostname='Source Offensive Server')` — шаблон с группами «Основное», «Безопасность и загрузки», «Сеть», «Боты», «SourceTV» (см. `cfg.js`).

#### Файлы конфигов (`csso/cfg`)

- `listCfgFiles()`: только обычные файлы с расширением `.cfg`, `.txt`, `.scr`; поля `{ name, size, sizeText, mtime, default }` (`default` — имя оканчивается на `_default.cfg|txt`); сортировка: `server.cfg` первым, остальные `localeCompare(..., 'ru')`.
- `readCfgFile(name)`: `validateCfgName` (только `.cfg/.txt/.scr`, без `/ \ .. \0`), 404 если нет, 400 если не файл, 413 если > 5 МБ; возвращает `{ name, content, size, mtime, path }` (UTF-8).
- `writeCfgFile(name, content)`: те же проверки, content — строка ≤ 5 МБ; `_writeCfgText` (бэкап + атомарная запись + синхронизация RCON-пароля для `server.cfg`); лог «Сохранён конфиг cfg/<name>»; возвращает `readCfgFile`.
- `createCfgFile(name, from)`: оба имени валидируются; 409 если `name` уже есть; 404 если `from` нет; копирует содержимое; лог «Создан конфиг cfg/<name> из <from>». Используется для `mapcycle.txt` из `mapcycle_default.txt`.
- `_backupCfg(name)`: если файл существует — копия в `panel/data/backups/<safeName>.<YYYYMMDD-HHMMSS>.bak` (локальное время; `safeName` — имя, где символы вне `\w . - [ ]` заменены на `_`); хранит 15 самых свежих копий на файл (по mtime), старые удаляет.

#### Плагины (`csso/custom`)

- `listPlugins()`: сканирует `CUSTOM_DIR` (enabled=true) и `DISABLED_DIR` (enabled=false); показывает папки и файлы `*.vpk`; пропускает имена на `.` и `readme.txt` в `disabled`; для каждой позиции `{ name, enabled, type:'folder'|'vpk', bytes, sizeText, files, mtime }`; размеры папок считаются рекурсивно (до 50 000 файлов) и кэшируются на 60 с (`sizeCache`); сортировка: включённые выше, затем по имени (`ru`). Возвращает `{ plugins, customPath, disabledPath, restartRequired: true }`.
- `togglePlugin(name, enabled)`: `validateEntryName`; источник `DISABLED_DIR`/`CUSTOM_DIR` в зависимости от `enabled`, цель — наоборот; 404 если источника нет, 409 если цель занята; `rename`, при `EXDEV` — `cp` + `rm`; чистит `sizeCache`; лог «Включён/Отключён плагин: … (нужен перезапуск сервера)»; возвращает `listPlugins()`.
- `removePlugin(name, enabled)`: источник по `enabled`; перенос в `TRASH_DIR/<name>.<YYYYMMDD-HHMMSS>` (EXDEV-фолбэк); лог; возвращает `listPlugins()`. Корзина не чистится автоматически.
- `installUpload(tmpFile, originalName)`:
  - имя = `path.basename(originalName)`, валидируется; имена на `.` запрещены;
  - `.vpk` → перенос в `CUSTOM_DIR/<name>` (409 если существует);
  - `.zip` → распаковка `win.extractZip` (PowerShell `Expand-Archive -Force`, таймаут 15 мин) во временную `TMP_DIR/install-<ts>`; фильтруются `__MACOSX` и `.DS_Store`;
    - если остался ровно один каталог — он переносится в `CUSTOM_DIR/<top>` (409 при конфликте);
    - иначе создаётся `CUSTOM_DIR/<base>` (base = имя zip без расширения) и в него переносятся все верхнеуровневые элементы (409 при конфликте);
  - в `finally` удаляются tmp-файл и каталог распаковки;
  - лог «Установлен плагин из ZIP/Загружен VPK-плагин: … (нужен перезапуск сервера)»; возвращает `{ installed:[name], type:'zip'|'vpk' }`.

> Плагины в CS:SO — это папки и `.vpk` в `csso/custom`; панель не валидирует содержимое архива, только расширение.

#### Карты (`csso/maps`)

- `getMaps()`: все `*.bsp` в `MAPS_DIR`; `{ name, kind, csso, legacy, size, mtime }`; `kind`: `de_*` → `defuse`, `cs_*` → `hostage`, `ar_*` → `armsrace`, иначе `other`; `csso = /_go$/i`, `legacy = /_old_go$/i`; сортировка по имени. Сейчас 56 карт.
- `hasMap(name)` — точное совпадение с одной из карт.

#### Опции запуска (`store.options`)

Структура и значения по умолчанию (`defaultOptions()` в `store.js`):

| Ключ | По умолчанию | Валидация в `updateOptions` |
|---|---|---|
| `exe` | `cssods_win64.exe` | только `DEDICATED_EXES` |
| `serverPort` | `27015` | `clampInt` 1–65535 |
| `map` | `de_dust2_go` | должна существовать в `csso/maps` |
| `maxplayers` | `16` | `clampInt` 1–64 |
| `gameType` | `classic` | пара `gameType`/`gameMode` должна быть в `GAME_MODES` |
| `gameMode` | `casual` | — |
| `tickrate` | `66` | `clampInt` 0–1000 |
| `insecure` | `true` | `Boolean(...)` |
| `extraArgs` | `''` | строка, обрезка до 500 символов |
| `rconPassword` | случайные 12 символов (`randomPassword`) | `^[\x21-\x7e]{4,64}$` |

- `updateOptions(partial)`: мержит с текущими; валидирует; считает `requiresRestart` (изменились exe/port/map/maxplayers/gameType/gameMode/tickrate/insecure/extraArgs). Если изменился `rconPassword`: пробует применить на живом сервере (`lastStatus?.running`), обновляет `rcon_password` в `server.cfg` (если файл есть; с бэкапом), сохраняет опции, сбрасывает RCON, логирует. Иначе просто сохраняет. Сбрасывает кэш статуса. Возвращает `{ options, requiresRestart }`.
- `getMeta()`: `{ panelVersion, node, options, maps, gameModes, dedicatedExes, maxUpload, paths:{root,game,cfg,custom,data,backups,disabled}, launchPreview }`.
- `getPanelInfo()`: `{ version, node, startedAt, bind, port, defaultPassword, paths:{root,game,cfg,custom,data,backups,disabled}, logFile }`.

#### Системные действия

- `startSteam()`: если `steam.exe` уже в процессах → `{ started:false, running:true }`; если Steam не найден → 400; иначе `win.launchSteam(path)` → `{ started:true, running:true, pid }`.
- `openFolder(kind)`: допустимые `kind`: `root`, `game`, `cfg`, `custom`, `data`, `backups`, `disabled`; запускает `explorer.exe <path>`; в UI есть кнопки для `game`, `cfg`, `custom`, `data`, `backups`, `root`.

### 4.3. `panel/lib/store.js`

- `DATA_DIR = panel/data`, `CONFIG_FILE = panel/data/config.json`, `STATE_FILE = panel/data/state.json`, `SESSION_TTL = 7 суток`.
- `config.json`:

```json
{
  "bind": "127.0.0.1",
  "port": 28100,
  "passwordHash": "scrypt$<hex salt>$<hex hash>",
  "options": { "...см. таблицу опций..." }
}
```

- `_loadConfig()`: читает `config.json`; если файла нет/не JSON — создаёт дефолтный (пароль `admin`, случайный `rconPassword`); иначе мержит с дефолтами (`{...base, ...loaded, options:{...base.options, ...loaded.options}}`), восстанавливает отсутствующие `passwordHash`/`rconPassword` и **перезаписывает файл** при каждом старте. Если JSON повреждён — он будет перезаписан дефолтами (пароль снова `admin`!).
- `save()` — атомарная запись `config.json` (`writeJsonAtomic`).
- `state.json` (через `getState/setState`): `{ lastStart: <ms>|null }`.
- Пароль: `hashPassword(pw)` → `scrypt$<16-байтная соль hex>$<64-байтный хэш hex>` (Node `crypto.scryptSync` с параметрами по умолчанию); `verifyPassword` — `timingSafeEqual`. `verify(pw)`, `isDefaultPassword()` (кэширует результат проверки `admin` по текущему хэшу), `changePassword(current, next)`: проверяет текущий (иначе `BAD_PASSWORD` → HTTP 401), новый 6–200 символов (иначе `WEAK_PASSWORD` → HTTP 400), сохраняет хэш, **очищает все сессии** (`clearSessions()`).
- Сессии: `Map<token, expiresAt>` в памяти; `createSession()` — `randomId(32)` (64 hex), TTL 7 дней; `checkSession(token)`; `destroySession(token)`; `clearSessions()`. При перезапуске панели все сессии теряются.
- `config.json` пишется при старте (мердж) и при каждом `setOptions`/`changePassword`.

### 4.4. `panel/lib/rcon.js`

- UDP-пакет Source RCON (little-endian): `size(int32) | id(int32) | type(int32) | body(utf8) | \0\0`; `size = 4 + 4 + body.length + 2 = 10 + body.length`.
- Типы: `SERVERDATA_AUTH = 3`, `SERVERDATA_AUTH_RESPONSE = 2`, `SERVERDATA_EXECCOMMAND = 2`, `SERVERDATA_RESPONSE_VALUE = 0`.
- `RconClient({ host='127.0.0.1', port, password, timeout=4000, quiet=220 })`:
  - один `udp4`-сокет, запросы сериализуются очередью промисов (`_enqueue`);
  - авторизация: шлёт `AUTH`; **игнорирует пустой `SERVERDATA_RESPONSE_VALUE`**, который Source-серверы шлют перед ответом; ждёт `SERVERDATA_AUTH_RESPONSE`: `id === pending.id` → успех, иначе (`-1`) → `RconError('Неверный пароль RCON', 'RCON_AUTH_FAILED')`; по таймауту `RCON_AUTH_TIMEOUT`; ошибка сокета/отправки → `RCON_SOCKET`/`RCON_SEND`;
  - выполнение: шлёт `EXECCOMMAND`; собирает части ответа с тем же `id`; после последнего пакета ждёт `quiet` мс и резолвит склеенный `body`; по таймауту `RCON_TIMEOUT` (текст «RCON не ответил на команду»); пустой ответ → `''`;
  - `exec(command, { timeout })`: пустая команда → `RCON_EMPTY`; таймаут по умолчанию `this.timeout` (менеджер создаёт клиент с 3000 мс и передаёт свои 2000–6000 мс);
  - `close()`: закрывает сокет, отклоняет ожидающий запрос `RCON_CLOSED`.
- `RconError` имеет `code`. `encodePacket`/`decodePacket` экспортируются (использовались в mock-тестах).

### 4.5. `panel/lib/cfg.js`

- `parseCfg(text)` → `{ values: Map, entries: [{key, value, line, comment}] }`. Строки-комментарии: `//`, `#`, пустые. Ключ: `[A-Za-z0-9_]+`, значение — остаток строки; хвостовой комментарий `//` (с пробелом/началом перед ним, вне кавычек) отделяется; окружающие кавычки снимаются, `\"` → `"`. В `values` побеждает последнее значение. Строки без пары «ключ значение» (например `exec foo.cfg`, `map de_dust2_go`) игнорируются.
- `formatValue(value)`, `updateCfgText(text, changes)` — см. §4.2.
- `defaultServerCfg(rconPassword, hostname)` — шаблон `server.cfg` (CRLF).
- `allowedServerCfgFiles()` — список из 8 файлов (см. §4.2).

### 4.6. `panel/lib/win.js`

- `runFile(file, args, {timeout=20s, maxBuffer=8MB, cwd})` — `execFile` с `windowsHide: true`, `encoding: 'utf8'`.
- `powershell(script, timeout)` — `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command <script>`.
- `listProcesses()` — `tasklist.exe /FO CSV /NH` → `[{name, pid, session, sessionNumber, memory}]`; ошибки → `[]`.
- `filterProcesses(procs, names)` — регистронезависимый фильтр по имени.
- `getProcessStartTime(pid)` — PowerShell `Get-Process -Id <pid>` → `.StartTime.ToString('o')` → мс (нужен для `startedAt`, если нет `lastStart`).
- `killPids(pids)` — `taskkill.exe /PID <pid> /T /F` параллельно.
- `getUdpListeners()` — `netstat.exe -ano -p UDP` → `Map<port, Set<pid>>`.
- `findSteamPath()` — `reg.exe query` для `HKCU\Software\Valve\Steam` → `SteamExe`, `HKLM\SOFTWARE\WOW6432Node\Valve\Steam`/`HKLM\SOFTWARE\Valve\Steam` → `InstallPath` (+`\steam.exe`), затем `%ProgramFiles(x86)%\Steam\steam.exe`, `%ProgramFiles%\Steam\steam.exe`, затем `<текущая рабочая папка процесса панели>\steam.exe`.
- `getSteamInfo(processes)` — `{ running, pid, installed, path }`; путь кэшируется на 60 с.
- `launchSteam(path)`, `launchDetached(file, args, cwd)` — `spawn(..., {detached:true, stdio:'ignore'})` + `unref()`; `openFolder(path)` — `explorer.exe <path>`.
- `extractZip(zipPath, destDir)` — `Expand-Archive -LiteralPath '<zip>' -DestinationPath '<dest>' -Force` (пути экранируются `'` → `''`), таймаут 15 мин.
- `waitForProcess(names, timeoutMs, intervalMs)` — опрос `listProcesses` до появления процесса.

### 4.7. `panel/lib/utils.js`

`ensureDir`, `exists`, `readJson(file, fallback)`, `writeJsonAtomic`, `readText`, `writeTextAtomic` (tmp `<file>.<pid>.tmp` + rename, UTF-8), `escapeRegExp`, `formatBytes`, `timestampForFile(date)` → `YYYYMMDD-HHMMSS` (локальное время), `sleep`, `randomId(bytes)` → hex, `randomPassword(length)` (алфавит без похожих символов `0/O/1/I/l`), `clampInt(value, min, max, fallback)`, `stripBom`, `tailLines(file, maxLines, maxBytes)` (читает хвост файла без загрузки целиком), `parseCsvLine`.

---

## 5. HTTP API

Все ответы — JSON (`Cache-Control: no-store`), кроме статики, SSE и скачивания лога.
Успех: `{ "ok": true, ... }`. Ошибка: `{ "ok": false, "error": "...", "code": "..."? }`.
Для всех маршрутов ниже, кроме `/api/session` и `/api/login`, нужна сессионная cookie (иначе `401`).

| Метод и путь | Тело / параметры | Что делает / возвращает |
|---|---|---|
| `GET /api/session` | — | `{ authenticated, defaultPassword }` (публичный) |
| `POST /api/login` | `{ password }` | ставит cookie; `{ ok:true, defaultPassword }`; 401/429 (публичный) |
| `POST /api/logout` | — | удаляет сессию, сбрасывает cookie |
| `GET /api/meta` | — | `manager.getMeta()` (см. §4.2) |
| `GET /api/status?force=1` | — | `{ status }` (см. §4.2) |
| `GET /api/logs?after=<id>&limit=<n>` | — | `{ lines, lastId }` (limit 1–2000, по умолчанию 300) |
| `GET /api/logs/download` | — | `text/plain; charset=utf-8`, `Content-Disposition: attachment; filename="csso-console.log"`; последние 2500 записей кольца в виде `<ISO> [src] text` |
| `GET /api/events` | — | SSE-поток записей лога |
| `GET /api/options` | — | `{ options, launchPreview }` |
| `POST`/`PUT /api/options` | частичный объект опций | `{ options, requiresRestart, launchPreview }` |
| `POST /api/server/start` | — | `{ ok, detected, processes, command }` |
| `POST /api/server/stop` | — | `{ ok, stopped, alreadyStopped? }` |
| `POST /api/server/restart` | — | как `start()` |
| `POST /api/server/command` | `{ command }` | `{ response }` |
| `POST /api/server/say` | `{ message }` | `{ response }` |
| `POST /api/server/exec-cfg` | `{ file }` | `{ response }` |
| `GET /api/config/server?file=<имя>` | — | `{ config }` (`getServerConfig`) |
| `POST`/`PUT /api/config/server` | `{ file, changes? }` или `{ file, raw? }` | `{ config, options }` |
| `GET /api/files` | — | `{ files }` (`listCfgFiles`) |
| `GET /api/files/content?name=<имя>` | — | `{ file }` (`readCfgFile`) |
| `POST`/`PUT /api/files/content` | `{ name, content }` | `{ file, options }` |
| `POST /api/files/create` | `{ name, from }` | `{ file }` |
| `GET /api/plugins` | — | `{ plugins, customPath, disabledPath, restartRequired }` |
| `POST /api/plugins/toggle` | `{ name, enabled }` | обновлённый список плагинов |
| `POST /api/plugins/remove` | `{ name, enabled }` | обновлённый список плагинов |
| `POST /api/plugins/upload?filename=<имя>` | сырые байты (`application/octet-stream`), ≤ 3 ГБ | `{ ok, installed:[...], type }` |
| `GET /api/maps` | — | `{ maps }` |
| `POST /api/map/change` | `{ map }` | `{ response, map }` |
| `POST /api/player/kick` | `{ userId, reason? }` | `{ response }` |
| `POST /api/player/ban` | `{ userId, minutes?, reason? }` | `{ response }` |
| `GET /api/panel` | — | `{ panel }` (`getPanelInfo`) |
| `POST /api/panel/password` | `{ current, next }` | меняет пароль, очищает сессии, выдаёт новую cookie; `{ ok:true }` |
| `POST /api/system/steam/start` | — | `{ started, running, pid? }` |
| `POST /api/system/open-folder` | `{ folder }` | `{ opened:true, path }` |

Коды ошибок: `400` — валидация; `401` — нет сессии / неверный пароль; `403` — Origin; `404` — не найдено / неизвестный API; `409` — конфликт (плагин/файл уже есть, сервер уже запущен / не запущен); `413` — слишком большой запрос/файл; `429` — слишком много попыток входа; `500` — внутренняя ошибка (включая ошибки RCON).

---

## 6. Данные панели (`panel/data`)

| Файл/папка | Содержимое | Можно ли удалять/двигать |
|---|---|---|
| `config.json` | `bind`, `port`, `passwordHash`, `options` | Удаление/повреждение сбрасывает всё к дефолтам (пароль снова `admin`, новые опции; `rcon_password` затем подтянется из `server.cfg`). Переносим между копиями дистрибутива |
| `state.json` | `{ lastStart }` | Можно удалить: время работы будет определено через PowerShell при следующем статусе |
| `panel.log`, `panel.log.1` | журнал действий, UTF-8 | Можно удалять; при >2 МБ ротация в `.1` |
| `backups/*.bak` | `<safeName>.<YYYYMMDD-HHMMSS>.bak` (до 15 на файл) | Можно копировать/удалять/восстанавливать вручную |
| `disabled/<name>` | отключённые плагины | Возврат в `csso/custom` вручную = включение |
| `trash/<name>.<YYYYMMDD-HHMMSS>` | «удалённые» плагины | Восстановление: перенести в `csso/custom` и убрать суффикс `.YYYYMMDD-HHMMSS` |
| `tmp/` | временные загрузки/распаковки | Можно чистить при остановленной панели |

Примечание: `panel.log` — корректный UTF-8; в PowerShell читать `Get-Content panel\data\panel.log -Encoding UTF8` (без `-Encoding UTF8` в старых консолях видна «кракозябра» из-за кодовой страницы, сам файл не повреждён).

---

## 7. Frontend (`panel/public`)

### `index.html`

- Логин-экран `#login-screen` (форма `#login-form`, поле `#login-password`, кнопка показать `#login-eye`, ошибка `#login-error`).
- Каркас `#app`: сайдбар `#sidebar` (кнопки `.nav-item[data-page]`: `dashboard`, `console`, `server`, `startup`, `configs`, `plugins`, `maps`, `panel`; бейдж `#console-badge`; статус `#side-dot/#side-status-text/#side-status-sub`; `#logout-btn`), оверлей `#sidebar-overlay`, топбар (`#menu-toggle`, `#page-title`, `#top-status/#top-status-text`, `#top-addr`, `#refresh-status`), контейнер предупреждений `#global-warnings`.
- 8 `<section class="page" id="page-<page>">`:
  - `page-dashboard`: hero (`#btn-start`, `#btn-restart`, `#btn-stop`, `#dash-state`, `#dash-uptime`, `#dash-map`, `#dash-mode`, `#dash-exe`, `#dash-hostname`), 4 статистики (`#stat-players`, `#stat-map`, `#stat-port`, `#stat-steam`), список игроков `#players-list` + `#players-refresh`, мини-консоль `#console-preview`, быстрые действия (`#quick-map`, `#quick-map-btn`, `#quick-say-form`, `#quick-say-input`, `#quick-restart-panel`, `#quick-console`), информация (`#info-mode`, `#info-rcon`, `#info-pid`, `#info-tickrate`, `#info-log`, `#info-steam`, `#info-steam-start`).
  - `page-console`: `#console-rcon-chip`, `#console-autoscroll`, `#console-clear`, ссылка `/api/logs/download`, `#console-output`, форма `#console-form`/`#console-input`, быстрые команды `.chip-btn[data-cmd]`.
  - `page-server`: `#settings-file` (выбор файла), вкладки `#settings-tabs` (`form`/`raw`), `#settings-file-state`, `#settings-form` (генерируется из `SETTINGS_GROUPS`), `#settings-raw-text`, `#settings-save`, `#settings-exec`, `#settings-reload`, `#settings-save-state`.
  - `page-startup`: `#startup-start/restart/stop`, поля `#opt-exe`, `#opt-port`, `#opt-maxplayers`, `#opt-tickrate`, `#opt-map`, `#opt-gametype`, `#opt-gamemode`, `#opt-rcon` (+ `#rcon-generate`, `#rcon-copy`), `#opt-extra`, `#opt-insecure`, `#startup-save`, `#startup-save-start`, `#startup-save-state`, `#launch-preview`, Steam-карточка (`#steam-dot`, `#steam-state-text`, `#steam-path`, `#startup-steam`).
  - `page-configs`: `#configs-new-mapcycle`, `#configs-refresh`, `#file-list`, `#files-count`, `#editor-name`, `#editor-path`, `#editor-state`, `#editor-reload`, `#editor-download`, `#editor-save`, `#file-editor`.
  - `page-plugins`: `#plugins-refresh`, `#plugins-restart`, `#plugin-file` (multiple), `#plugin-dropzone`, `#upload-progress/#upload-name/#upload-percent/#upload-bar`, `#plugins-enabled` (+ `#plugins-enabled-count`), `#plugins-disabled` (+ `#plugins-disabled-count`), `#plugins-path`.
  - `page-maps`: `#maps-search`, `#maps-filter` (all/csso/legacy/defuse/hostage/armsrace), `#maps-refresh`, `#maps-current`, `#maps-count`, `#map-grid`.
  - `page-panel`: `#password-form` (`#pw-current`, `#pw-next`, `#pw-confirm`), `#panel-info` (`#panel-url`, `#panel-version`, `#panel-node`, `#panel-uptime`, `#panel-game-dir`, `#panel-data-dir`), кнопки `[data-folder]`, `#panel-logout`.
- Внизу: `#toasts`, `#modal-root`; SVG-спрайт с символами `#i-*`; подключён только `/app.js` (без внешних CDN).

### `js/app.js`

Один IIFE, без сборки и модулей. Основные элементы:

- `PAGE_TITLES` — карта страниц → русские заголовки.
- `state` — `{ meta, status, logs, lastLogId, unseen, page, pollTimer, statusPending, events, entered, settingsLoaded, settingsFile, settingsTab, settingsDirty, settingsConfig, files, fileCurrent, fileDirty, pluginsLoaded, maps, consoleAutoScroll }`.
- `api(path, {method, body})` — `fetch` с `credentials: 'same-origin'`, JSON; при `401` вызывает `showLogin()` и бросает `ApiError`; при `!res.ok || data.ok === false` бросает `ApiError(message, status)`. Компоненты игнорируют тосты при `err.status === 401`.
- Модалки: `confirmAction({title, message, confirmText, cancelText, danger})` → `Promise<boolean>`; `banDialog(player)`; `showToast(message, type, timeout)`.
- Авторизация: `boot()` → `bindEvents()` → `checkSession()`; при успехе `enterApp()`: скрывает логин, `loadMeta()`, `loadInitialLogs()`, `refreshStatus(true)`, `connectEvents()`, запускает `setInterval(refreshStatus, 4000)` (только если `!document.hidden`), переходит на страницу из `location.hash` или `dashboard`. `logout()` → `POST /api/logout` → `showLogin()`.
- Навигация: `navigate(page, {push})` переключает `.page.active`, `.nav-item.active`, обновляет `#page-title`, `history.replaceState(null, '', '#'+page)`; при уходе со страницы `server` с несохранёнными изменениями — `window.confirm`. Ленивая загрузка данных при первом входе на страницу: `server` → `loadSettings()`, `configs` → `loadConfigFiles()`, `plugins` → `loadPlugins()`, `maps` → `refreshMaps()`, `panel` → `loadPanelInfo()`; `startup` → `fillStartupFromOptions()` + `refreshStatus(false)`. Слушается `hashchange`.
- Статус: `refreshStatus(force)` (`/api/status?force=1` при force), `renderStatus()`, `renderWarnings(s)` (кнопки `[data-warning-action]`: `start-steam`, `open-panel-settings`), `renderDashboard(s)`, `renderPlayers(s)` (кнопки kick/ban), `renderStartupStatus`, `renderConsoleStatus`, `renderMapsCurrent`. Кнопки запуска/остановки/перезапуска блокируются по `s.running`; также блокируются быстрые действия на обзоре (смена карты `#quick-map-btn`, поле и кнопка `say`) и кнопки смены карты на странице «Карты». Поле ввода консоли и кнопка «Применить (exec)» в UI по статусу не блокируются — при выключенном сервере сервер отвечает `409 «Сервер не запущен»` (тост с ошибкой).
- Консоль: `loadInitialLogs()` (`/api/logs?limit=400`), `connectEvents()` (`new EventSource('/api/events')`, `onmessage` → `handleLogEntry`), `syncLogs()` (`/api/logs?after=lastLogId`, запасной вариант), `runConsoleCommand(cmd)` (`POST /api/server/command`, история в `localStorage['csso.panel.cmdHistory']`, до 50 команд), счётчик непрочитанных `#console-badge`.
- Действия: `serverAction(action, btn, confirmOpts)` (`POST /api/server/<action>`), `startSteam(btn)`, `changeMap(map)`, `uploadFile(file)` (XHR с прогрессом на `/api/plugins/upload?filename=...`, проверка расширения и `maxUpload`), `uploadFiles(files)` (последовательно).
- Настройки сервера: `SETTINGS_GROUPS` — жёстко заданные в JS 4 группы и 45 полей:
  - «Основное»: `hostname`, `sv_password`, `rcon_password`, `sv_lan`, `sv_region`, `sv_tags`, `sv_pure`, `sv_cheats`;
  - «Сеть и загрузки»: `sv_downloadurl`, `sv_allowdownload`, `sv_allowupload`, `sv_minrate`, `sv_maxrate`, `sv_mincmdrate`, `sv_maxcmdrate`, `sv_minupdaterate`, `sv_maxupdaterate`;
  - «Игровой процесс»: `mp_friendlyfire`, `mp_autoteambalance`, `mp_limitteams`, `mp_maxrounds`, `mp_roundtime`, `mp_timelimit`, `mp_freezetime`, `mp_startmoney`, `mp_buytime`, `mp_warmuptime`, `mp_warmup_num_players_to_start`, `mp_halftime`, `mp_match_can_clinch`, `mp_forcecamera`, `mp_solid_teammates`, `sv_alltalk`, `sv_deadtalk`, `sv_talk_enemy_living`, `sv_talk_enemy_dead`, `mp_weapons_allow_typecount`, `mp_weapons_allow_taser`, `mp_randomspawn`, `sv_infinite_ammo`, `ammo_grenade_limit_total`;
  - «Боты»: `bot_quota`, `bot_difficulty`, `bot_join_after_player`, `bot_stop`.
  - `fillFileSelect()` строит список файлов: `server.cfg` + `gamemode_<mode.id>_server.cfg` для всех режимов, **кроме `custom`** (там `★` у текущего режима).
  - `renderSettings()` создаёт поля с `data-key`/`data-initial`; отсутствующие в файле значения показываются из `def`. `collectSettingsChanges()` отправляет только изменённые поля. Вкладка «Исходник» сохраняет `raw` целиком. `execSettings()` → `POST /api/server/exec-cfg`.
- Плагины: `renderPluginList(root, list, enabled)` — чекбокс включения + кнопка удаления; `togglePlugin`, `removePlugin`; после — перезагрузка списка.
- Карты: `renderMaps()` — поиск, фильтр, карточки; кнопка смены карты `button[data-map]` отключена, если карта текущая или сервер не запущен (текст «Текущая карта» / «Сервер выключен» / «Сменить карту»).
- Панель: `loadPanelInfo()` (`/api/panel`), смена пароля (`POST /api/panel/password`, после успеха — тост и очистка полей), кнопки папок (`POST /api/system/open-folder`).
- Запуск: `fillStartupFromOptions()` заполняет селекты из `meta` и текущих опций; `buildLaunchPreview()` дублирует серверную логику сборки аргументов на клиенте (для предпросмотра); `saveStartup()` валидирует и шлёт `POST /api/options`; «Сохранить и запустить» вызывает `saveStartup({quiet:true})` затем `serverAction('start', ...)`.
- `boot()` вызывается в конце файла.

### `css/style.css`

- Тёмная тема; переменные в `:root` (цвета, радиусы, тени). Сайдбар фиксирован слева на десктопе; при ширине ≤ 900 px превращается в выезжающую панель (`#sidebar.open`, `#sidebar-overlay.visible`, кнопка `#menu-toggle`). Дополнительные брейкпоинты: 1180, 900, 640, 460 px (сетки карточек в 1–2 колонки, компактные отступы).
- Классы состояния: `.loading` (спиннер на кнопке), `.spinning` (иконка обновления), `.dirty`/`.saved` (`.save-state`), `.toast.success|error|warn|info`, `.hidden`.

---

## 8. Что можно перемещать и менять

### 8.1. Безопасно перемещать (код не править)

| Что | Куда | Условия / последствия |
|---|---|---|
| **Весь дистрибутив** (`<папка сервера>`) | любой путь, другой диск, переименование корневой папки | Панель и сервер должны быть остановлены. Все пути вычисляются от `__dirname`; `Panel.bat` использует `%~dp0`. После переноса просто запустить `Panel.bat` |
| Папка `panel` (переименование) | на том же уровне вложенности `ROOT/<новое имя>` | `ROOT` = на 2 уровня выше `panel/lib`, поэтому глубина должна сохраниться (`<root>/<папка>/lib`). Поправить `Panel.bat` (`node "<папка>\server.js" --open`) и при желании `package.json` |
| Копия `panel/data/config.json` | в другую копию дистрибутива | Переносятся пароль панели, `bind/port` и все опции запуска. При старте `rcon_password` может быть перезаписан значением из `server.cfg` той копии (см. §4.2) |
| `panel/data/backups`, `disabled`, `trash` | копировать/архивировать | Не обязательны для работы; `disabled`/`trash` можно переносить только при остановленной панели |
| Отдельные `.bak` | удалить или вернуть в `csso/cfg` | Для восстановления: скопировать `backups/<safeName>.<timestamp>.bak` в `csso/cfg/<исходное имя>` (суффикс отбросить) |
| Отдельные плагины вручную | `csso/custom` ↔ `panel/data/disabled` ↔ `panel/data/trash` | Включён = `<custom>/<имя>`; выключен = `<disabled>/<имя>`; в корзине имя имеет суффикс `.YYYYMMDD-HHMMSS` — при восстановлении суффикс убрать. Нужен перезапуск сервера |
| `panel/data/panel.log`, `panel.log.1`, `state.json`, `tmp/*` | удалить | Безопасно при остановленной панели (журнал/временные файлы; `state.json` пересоздастся) |
| `csso/cfg/*` (`cfg`, `txt`, `scr`) | править в панели или вручную | Панель делает бэкап перед своей записью; ручные правки не бэкапятся |
| Карты `*.bsp` | добавлять/удалять в `csso/maps` | Список в панели обновляется по кнопке «Обновить»/перезагрузке страницы; формат имени определяет `kind`/`csso`/`legacy` |
| Плагины `csso/custom` | добавлять папки/`.vpk` вручную | Появятся в панели после «Обновить»; применятся после перезапуска сервера |

### 8.2. Меняется через настройки (без правки кода)

| Что | Где | Когда применяется |
|---|---|---|
| Порт и `bind` панели | `panel/data/config.json` (поля `port`, `bind`) | Только после **перезапуска панели** (файл не отслеживается). `bind` вне `127.0.0.1/::1/localhost` → предупреждение в UI |
| Пароль панели | Раздел «Панель» или `POST /api/panel/password` | Сразу; все сессии сбрасываются, текущей выдаётся новая cookie |
| exe, порт сервера, карта, режим, слоты, тикрейт, `-insecure`, доп. аргументы, RCON-пароль | Раздел «Запуск» (`/api/options`) | После **перезапуска сервера** (RCON-пароль — сразу, если сервер запущен и RCON доступен, и синхронизируется в `server.cfg`) |
| Содержимое `server.cfg` и `gamemode_*_server.cfg` | Раздел «Настройки сервера» | После смены карты или перезапуска сервера; кнопка «Применить (exec)» выполняет `exec <файл>` сразу на работающем сервере |
| Остальные файлы `csso/cfg` | Раздел «Конфиги» | Вручную (обычно `exec`/перезапуск карты) |
| Плагины (вкл/выкл/установка/удаление) | Раздел «Плагины» | После перезапуска сервера |

### 8.3. Нельзя перемещать/менять без правки кода

| Ограничение | Где зашито | Что поправить при необходимости |
|---|---|---|
| `panel/data` должна лежать внутри `panel` | `DATA_DIR` в `store.js` и `manager.js` (производные `DISABLED_DIR`, `TRASH_DIR`, `TMP_DIR`, `BACKUP_DIR`, `PANEL_LOG`) | Вынести путь в один конфиг/переменную окружения в обоих файлах |
| Папка игры должна называться `csso` и лежать в `ROOT` | `GAME_DIR = ROOT/csso`, `' -game csso'` в `_buildArgs` | Поменять обе константы/строку |
| exe сервера должен лежать в `ROOT` и называться `cssods_win64.exe`/`cssods_win32.exe` | `DEDICATED_EXES` и `path.join(ROOT, opts.exe)` | Добавить имя в `DEDICATED_EXES` (используется и для поиска процессов) |
| Глубина вложенности `panel` | `ROOT = path.resolve(__dirname, '..', '..')` | Пересчитать относительный путь |
| Карты только из `csso/maps/*.bsp` | `MAPS_DIR` / `getMaps` | Поменять путь/расширение |
| Список файлов настроек сервера (8 шт.) | `allowedServerCfgFiles()` в `cfg.js` **и** `fillFileSelect()` в `app.js` | Обновить в обоих местах |
| Поля формы настроек (45 шт.) | `SETTINGS_GROUPS` в `app.js` | Добавить/убрать поле в JS |
| Режимы игры и их `typeIndex`/`modeIndex` | `GAME_MODES` в `manager.js` (+ `gamemodes.txt` игры) | Обновить `GAME_MODES`; при наличии override-файла — allowlist в `cfg.js`; UI подхватит автоматически (кроме правила пропуска `custom`) |
| Шаблон нового `server.cfg` | `defaultServerCfg()` в `cfg.js` | Править там |
| Значения опций по умолчанию, пароль `admin`, порт 28100 | `defaultOptions()`/`defaultConfig()` в `store.js` | Учесть, что существующий `config.json` имеет приоритет (сбросить его для применения) |
| Шаблон заголовка `gamemode_*_server.cfg` | `saveServerConfig()` в `manager.js` | — |
| Порт/адрес RCON-сервера | `_getRcon()` всегда `127.0.0.1` | Локальный сервер; для удалённого RCON нужно править `_getRcon` |
| Только локальные карты/конфиги; мастерская, автоперезапуск, HTTPS | не реализовано | Новые функции |

### 8.4. Перенос на другой компьютер

1. Остановить панель и сервер.
2. Скопировать весь дистрибутив (папка игры + exe + `panel`). Для сохранения настроек и пароля — вместе с `panel/data` (или только `config.json`).
3. Установить Node.js 18+ (и Steam для запуска сервера).
4. Запустить `Panel.bat`; при необходимости поправить порт/пароль в разделе «Панель».
5. Порт сервера (по умолчанию 27015/UDP) открыть в брандмауэре/роутере, если нужен доступ извне.

---

## 9. Безопасность

- Панель по умолчанию слушает только `127.0.0.1`; `bind` в `config.json` можно изменить, но UI покажет предупреждение.
- Пароль панели — scrypt-хэш (соль 16 байт, ключ 64 байта), сравнение `timingSafeEqual`; в `config.json` и логах пароль не хранится. Пароль RCON хранится в `config.json` открытым текстом и передаётся серверу аргументом `+rcon_password` (виден в списке процессов/командной строке — ограничение Source-серверов).
- Сессии: случайный 64-hex токен, TTL 7 дней, память процесса; cookie `HttpOnly; SameSite=Strict; Path=/` (без `Secure`, т.к. HTTP). При смене пароля все сессии уничтожаются.
- Ограничение попыток входа: 20 неудач за 10 минут на IP → 429.
- CSRF: проверка `Origin` для не-GET/HEAD `/api/*` + `SameSite=Strict`. Запросы без `Origin` (не-браузерные клиенты) допускаются.
- CSP запрещает внешние скрипты/стили/подключения; `X-Frame-Options: DENY`.
- Path traversal: имена файлов/плагинов проверяются `validateEntryName`/`validateCfgName` (`path.basename(name) === name`, запрет `/ \ \0`, `.` и `..`); API конфигов сервера — строгий allowlist.
- Стандартный пароль `admin` — предупреждение в UI и в консоли при старте.
- Не публикуйте панель в интернет без необходимости; для удалённого доступа — VPN или обратный прокси с HTTPS.

---

## 10. Известные ограничения и подводные камни

1. **Steam обязателен** для реального запуска CS:SO. Без запущенного Steam `cssods_win64.exe` висит на заставке, грузит CPU, не открывает UDP-порт и не пишет лог. Панель покажет предупреждение и (после 15 с) `not-listening`.
2. **Нет stdout**: консоль сервера читается только из файла (`qconsole.log`/`console.log`) с `-condebug`. Если сервер не пишет лог — консоль пуста.
3. **Панель не следит за `config.json`** — смена `port`/`bind` вручную требует перезапуска панели.
4. **`server.cfg` синхронизируется с опциями только при старте панели и при сохранении через панель.** Если править `server.cfg` вручную при работающей панели и сменить там `rcon_password`, панель узнает об этом только после перезапуска панели (или сохранения через раздел «Настройки сервера»).
5. **`gamemode_custom_server.cfg` исключён намеренно** — в `csso/gamemodes.txt` у custom нет `execifexists`; если добавить ему override, нужно обновить `allowedServerCfgFiles()` в `cfg.js` и `fillFileSelect()` в `app.js`.
6. **Плагины применяются только после перезапуска сервера** (`custom` сканируется при старте). `listPlugins` всегда возвращает `restartRequired: true`.
7. **Корзина плагинов не чистится автоматически** — `panel/data/trash` растёт, чистить вручную при остановленной панели.
8. **Бэкапы конфигов**: до 15 последних на файл, удаляются по mtime при следующей записи; бэкап делается только при записи через панель.
9. **Редактор конфигов**: только `.cfg/.txt/.scr` до 5 МБ; кодировка UTF-8 (BOM снимается только при чтении лога, не конфигов — `readText` читает как есть, `writeTextAtomic` пишет UTF-8 без BOM).
10. **`updateCfgText`** не удаляет дубликаты ключей (обновляет все строки), нормализует значения (кавычки/пробелы/внутренние `"` → `'`), не понимает многострочные значения и команды без значения. Ключи только `[A-Za-z0-9_]+`.
11. **RCON-пароль**: допустимы `^[\x21-\x7e]{4,64}$` (без пробелов, только ASCII). Смена пароля на живом сервере выполняется командой `rcon_password "..."`; если RCON недоступен — применится после перезапуска сервера.
12. **`stop()`** шлёт `quit` только если знает, что RCON онлайн (или порт слушается при отсутствии `lastStatus`); иначе через 5 с — `taskkill /T /F`.
13. **`start()`** возвращает `detected: false` (не ошибку), если процесс не появился за 12 с; `lastStart` ставится на момент обнаружения процесса (uptime приблизительный). После перезапуска панели при уже запущенном сервере используется сохранённый `lastStart` из `state.json`; если его нет — реальное время старта процесса через PowerShell.
14. **Кэши**: статус 700 мс, RCON-статус 2500 мс, размеры папок плагинов 60 с, путь к Steam 60 с.
15. **Логи**: кольцо в памяти 2500 записей; SSE отдаёт только новые записи; при переполнении старые вытесняются; `panel.log` пишется всегда (включая строки сервера) и ротируется только в `.1`. `logs/download` отдаёт последние 2500 записей кольца, а не файл `qconsole.log` целиком.
16. **Загрузка плагинов**: только по расширению (`.zip`/`.vpk`), содержимое не проверяется; распаковка ZIP через PowerShell `Expand-Archive` (может быть медленной на больших архивах; лимит 3 ГБ, таймаут 15 мин). ZIP с единственной корневой папкой ставится как эта папка; иначе — в папку с именем архива. `__MACOSX` и `.DS_Store` игнорируются. Пустой/битый ZIP может создать пустую папку или вернуть ошибку PowerShell.
17. **VPK в корне игры** (`csso_pak_*.vpk`, ~52 шт., ~10.8 ГБ) панель не сканирует и не трогает — плагинами считаются только объекты в `csso/custom`.
18. **Список плагинов** показывает только папки и `*.vpk`; файлы вроде `readme.txt` игнорируются; скрытые (начинающиеся с `.`) пропускаются.
19. **Карты**: только `csso/maps/*.bsp`; классификация по префиксу имени (`de_`, `cs_`, `ar_`, суффиксы `_go`, `_old_go`) условная.
20. **Настройки на странице «Запуск»**: при каждом переходе на страницу `fillStartupFromOptions()` заново заполняет поля из сохранённых опций — несохранённые правки на этой странице теряются при уходе и возврате.
21. **Предпросмотр команды запуска** на клиенте (`buildLaunchPreview`) дублирует `_buildArgs`; при изменении серверной логики нужно править оба места.
22. **Сессии не переживают перезапуск панели**; вход по паролю заново.
23. **Повреждённый `config.json`** автоматически перезаписывается дефолтами (пароль снова `admin`, новый случайный RCON-пароль подтянется из `server.cfg` при наличии).
24. **Сервер не перезапускается автоматически** при падении; панель не останавливает сервер при закрытии; нет управления мастерской Steam; нет HTTPS.
25. **Windows-only**: на Linux/macOS `win.js` не работает.
26. **Один экземпляр панели на порт**: при занятом порте — `EADDRINUSE` и выход. Две панели на одном дистрибутиве с разными портами будут конфликтовать за `config.json`/процессы сервера.
27. **Удалённый RCON** не поддерживается (`_getRcon` всегда `127.0.0.1`).
28. **Панель не проверяет `csso/gamemodes.txt`** — соответствие `GAME_MODES` движку поддерживается вручную.

---

## 11. Как расширять

### Добавить API-маршрут
1. В `panel/lib/manager.js` добавить метод в `ServerManager` (ошибки — через `fail(message, status, code)`).
2. В `panel/server.js` в `handleApi` (после проверки авторизации) добавить ветку `if (pathname === '/api/...' && method === 'POST') { ... }`.
3. Во фронтенде вызвать через `api('/api/...', { method:'POST', body:{...} })`.

### Добавить страницу в UI
1. `index.html`: кнопка `.nav-item[data-page="<id>"]` в `<nav>` + `<section class="page" id="page-<id>">…</section>` в `.content`.
2. `app.js`: запись в `PAGE_TITLES`; при необходимости — функцию загрузки и вызов в `navigate()`.
3. Стили — в `style.css` (переменные из `:root`).

### Добавить поле в «Настройки сервера»
1. Добавить `{ key, label, type, def, options?, hint?, wide?, step? }` в нужную группу `SETTINGS_GROUPS` (`app.js`).
2. Если значение должно синхронизироваться при сохранении `server.cfg` (как `rcon_password`) — добавить логику в `_writeCfgText` (`manager.js`).
3. Сохранение уже работает через `updateCfgText` (ключ дописывается в файл при отсутствии).

### Добавить режим/тип игры
1. `GAME_MODES` в `manager.js` (`typeIndex`/`modeIndex` из `csso/gamemodes.txt`).
2. При наличии `gamemode_<modeId>_server.cfg` — добавить в `allowedServerCfgFiles()` (`cfg.js`) (и UI подхватит; правило пропуска относится только к `custom`).
3. Проверить, что движок игры знает этот тип/режим.

### Сменить порт панели / шаблон / дефолтный пароль
- Порт/bind: `panel/data/config.json` (и перезапуск).
- Шаблон `server.cfg`: `defaultServerCfg` в `cfg.js` (влияет только на новые файлы).
- Дефолтные опции/пароль/порт панели: `store.js` (`defaultOptions`, `defaultConfig`).

---

## 12. Как проверять

1. Синтаксис:
   ```powershell
   node --check panel\server.js; node --check panel\lib\manager.js; node --check panel\lib\rcon.js; node --check panel\lib\cfg.js; node --check panel\lib\store.js; node --check panel\lib\win.js; node --check panel\lib\utils.js; node --check panel\public\js\app.js
   ```
2. Запуск панели: `node panel\server.js` (или `Panel.bat`), открыть `http://127.0.0.1:28100`.
3. Проверка API (PowerShell, после логина):
   ```powershell
   $s = New-Object Microsoft.PowerShell.Commands.WebRequestSession
   Invoke-RestMethod -Uri 'http://127.0.0.1:28100/api/login' -Method Post -ContentType 'application/json' -Body '{"password":"admin"}' -WebSession $s
   Invoke-RestMethod -Uri 'http://127.0.0.1:28100/api/status?force=1' -WebSession $s
   Invoke-RestMethod -Uri 'http://127.0.0.1:28100/api/meta' -WebSession $s
   ```
   Либо Node-скрипт с `fetch` (как делалось ранее): проверять `/api/session`, логин (неверный/верный), `/api/meta`, `/api/status`, `/api/config/server` (сохранение с бэкапами и без потери комментариев), `/api/files`, загрузку ZIP/VPK, toggle/remove плагинов, `/api/maps`, `/api/map/change` (при выключенном сервере — ошибка 409), `/api/options` (валидация), `/api/logs/download`, смену пароля, 401 без сессии, logout. После тестов **обязательно** удалять тестовые файлы, плагины, бэкапы и корзину.
4. Mock-RCON (без реального сервера): локальный `dgram`-сокет отвечает на `AUTH` пустым `RESPONSE_VALUE` + `AUTH_RESPONSE`, на `EXECCOMMAND` — несколькими пакетами; проверять `RconClient`: успешная авторизация, многопакетный ответ, неверный пароль (`RCON_AUTH_FAILED`), таймаут (`RCON_TIMEOUT`/`RCON_AUTH_TIMEOUT`), `parseStatusText`. (Тестовый скрипт `test-rcon.js` лежал в `%TEMP%\opencode` и мог быть удалён — при необходимости воссоздать.)
5. Браузер (инструменты `tools.browser.*`): открыть `http://127.0.0.1:28100`, войти `admin`, пройти все 8 разделов, проверить отсутствие ошибок в консоли, сохранение настроек, загрузку плагинов, адаптив (390×844).
6. Реальный запуск сервера возможен только при запущенном Steam; без него процесс `cssods_*` надо завершить вручную (`Stop-Process` / `taskkill /PID <pid> /F`), иначе он останется висеть.
7. После проверок убедиться, что нет процессов `cssods_*` и тестовых артефактов в `csso/cfg`, `csso/custom`, `panel/data/{disabled,trash,backups,tmp}`.

---

## 13. Устранение неполадок

| Симптом | Причина / решение |
|---|---|
| Порт 28100 занят (`EADDRINUSE`) | Закрыть другой экземпляр панели или изменить `port` в `panel/data/config.json` |
| Забыт пароль панели | Остановить панель, переименовать/удалить `panel/data/config.json`, запустить снова → пароль `admin`, опции по умолчанию (RCON-пароль подтянется из `server.cfg`) |
| Сервер висит на заставке, порт не слушается, лог пуст | Не запущен Steam (или билд не может запуститься). Запустить Steam кнопкой в панели, перезапустить сервер |
| `RCON: нет ответа`, `Неверный пароль RCON` | Пароль в `panel/data/config.json` и `csso/cfg/server.cfg` разошёлся, либо сервер не слушает порт. Перезапустить панель (синхронизирует пароль из `server.cfg`) или перезапустить сервер из панели; проверить `netstat -ano -p UDP | findstr :27015` |
| Плагины не применяются | Перезапустить сервер (папка `custom` читается только при старте) |
| ZIP не загружается | Только настоящий `.zip`, не `.rar/.7z`; конфликт имени с существующим плагином/папкой; ошибка PowerShell `Expand-Archive` |
| `api` возвращает 500 с сообщением RCON | Сервер не отвечает по RCON (таймаут/неверный пароль/порт). Смотреть `panel/data/panel.log` и консоль панели |
| «кракозябры» в `panel.log` при чтении в PowerShell | Файл в UTF-8; читать с `-Encoding UTF8` |
| После перезапуска панели нужно входить заново | Сессии в памяти — это нормально |

---

## 14. Текущее состояние (на 21.12.2026)

- Панель **не запущена** (фоновый процесс Node был остановлен при перезапуске среды); запуск — `Panel.bat` или `node panel\server.js`.
- Сервер `cssods_*` не запущен; тестовых файлов/плагинов/бэкапов не осталось; `csso/custom` содержит только исходные `[Taunts] Fortnite Emotes`, `[VScripts] Base`, `readme.txt`.
- `csso/cfg/server.cfg` создан панелью (базовый шаблон); `gamemode_casual_server.cfg` и `panel-test.cfg` после тестов удалены.
- `panel/data/config.json`: `bind 127.0.0.1`, `port 28100`, пароль `admin` (стандартный, хэш), опции по умолчанию (`cssods_win64.exe`, `27015`, `de_dust2_go`, 16, `classic/casual`, `tickrate 66`, `insecure true`, сгенерированный `rconPassword`).
- Рабочий лог `panel/data/panel.log` содержит записи тестовых запусков; его можно удалить при остановленной панели.
