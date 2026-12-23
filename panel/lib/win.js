'use strict';

const { execFile, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { parseCsvLine, sleep } = require('./utils');

function runFile(file, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        windowsHide: true,
        timeout: options.timeout || 20000,
        maxBuffer: options.maxBuffer || 8 * 1024 * 1024,
        encoding: 'utf8',
        cwd: options.cwd,
      },
      (err, stdout, stderr) => {
        if (err) {
          err.stdout = stdout;
          err.stderr = stderr;
          reject(err);
          return;
        }
        resolve({ stdout: stdout || '', stderr: stderr || '' });
      }
    );
  });
}

function powershell(script, timeout = 15000) {
  return runFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
    timeout,
  });
}

/** List all running processes via tasklist. */
async function listProcesses() {
  let out = '';
  try {
    ({ stdout: out } = await runFile('tasklist.exe', ['/FO', 'CSV', '/NH'], { timeout: 15000 }));
  } catch {
    return [];
  }
  const result = [];
  for (const raw of out.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith('"')) continue;
    const fields = parseCsvLine(line);
    if (fields.length < 5) continue;
    const pid = Number.parseInt(fields[1], 10);
    if (!Number.isFinite(pid)) continue;
    result.push({
      name: fields[0],
      pid,
      session: fields[2],
      sessionNumber: fields[3],
      memory: fields[4],
    });
  }
  return result;
}

function filterProcesses(processes, names) {
  const wanted = new Set(names.map((n) => String(n).toLowerCase()));
  return processes.filter((p) => wanted.has(p.name.toLowerCase()));
}

async function getProcessStartTime(pid) {
  const n = Number.parseInt(pid, 10);
  if (!Number.isFinite(n) || n <= 0) return null;
  try {
    const { stdout } = await powershell(
      `$p = Get-Process -Id ${n} -ErrorAction Stop; $p.StartTime.ToString('o')`,
      8000
    );
    const line = stdout.trim().split(/\r?\n/).filter(Boolean).pop();
    const t = line ? Date.parse(line) : NaN;
    return Number.isFinite(t) ? t : null;
  } catch {
    return null;
  }
}

async function killPids(pids) {
  const unique = [...new Set(pids.filter((p) => Number.isFinite(Number(p))))];
  await Promise.all(
    unique.map((pid) =>
      runFile('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { timeout: 10000 }).catch(() => null)
    )
  );
}

/** Map of UDP port -> Set(pid), from netstat. */
async function getUdpListeners() {
  const map = new Map();
  let out = '';
  try {
    ({ stdout: out } = await runFile('netstat.exe', ['-ano', '-p', 'UDP'], { timeout: 15000 }));
  } catch {
    return map;
  }
  for (const raw of out.split(/\r?\n/)) {
    const parts = raw.trim().split(/\s+/);
    if (parts.length < 4 || parts[0].toUpperCase() !== 'UDP') continue;
    const local = parts[1];
    const pid = Number.parseInt(parts[parts.length - 1], 10);
    if (!Number.isFinite(pid)) continue;
    const m = local.match(/:(\d+)$/);
    if (!m) continue;
    const port = Number.parseInt(m[1], 10);
    if (!map.has(port)) map.set(port, new Set());
    map.get(port).add(pid);
  }
  return map;
}

let steamCache = { at: 0, value: null };

async function findSteamPath() {
  const candidates = [];
  const regQueries = [
    ['HKCU\\Software\\Valve\\Steam', 'SteamExe', 'direct'],
    ['HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam', 'InstallPath', 'dir'],
    ['HKLM\\SOFTWARE\\Valve\\Steam', 'InstallPath', 'dir'],
  ];
  for (const [key, value, kind] of regQueries) {
    try {
      const { stdout } = await runFile('reg.exe', ['query', key, '/v', value], { timeout: 8000 });
      const line = stdout.split(/\r?\n/).find((l) => l.includes(value) && l.includes('REG_'));
      if (!line) continue;
      const raw = line.split('REG_')[1]?.replace(/^[^\s]+\s+/, '').trim();
      if (!raw) continue;
      const p = kind === 'dir' ? path.join(raw, 'steam.exe') : raw.replace(/^"|"$/g, '');
      candidates.push(p);
    } catch {
      // ignore
    }
  }
  for (const env of ['ProgramFiles(x86)', 'ProgramFiles']) {
    if (process.env[env]) candidates.push(path.join(process.env[env], 'Steam', 'steam.exe'));
  }
  // Allow a steam.exe placed next to the server distribution.
  candidates.push(path.join(process.cwd(), 'steam.exe'));
  for (const c of candidates) {
    try {
      if (c && fs.existsSync(c)) return c;
    } catch {
      // ignore
    }
  }
  return null;
}

async function getSteamInfo(processes) {
  const runningProc = processes.find((p) => p.name.toLowerCase() === 'steam.exe');
  const now = Date.now();
  if (now - steamCache.at > 60000) {
    steamCache = { at: now, value: await findSteamPath() };
  }
  return {
    running: Boolean(runningProc),
    pid: runningProc ? runningProc.pid : null,
    installed: Boolean(steamCache.value),
    path: steamCache.value,
  };
}

function launchSteam(steamPath) {
  const child = spawn(steamPath, [], {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
    cwd: path.dirname(steamPath),
  });
  child.unref();
  return child.pid;
}

function launchDetached(file, args, cwd) {
  const child = spawn(file, args, {
    cwd,
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  });
  child.unref();
  return child.pid;
}

function openFolder(folderPath) {
  const child = spawn('explorer.exe', [folderPath], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
}

function powershellSingleQuote(s) {
  return String(s).replace(/'/g, "''");
}

async function extractZip(zipPath, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  const cmd =
    `Expand-Archive -LiteralPath '${powershellSingleQuote(path.resolve(zipPath))}' ` +
    `-DestinationPath '${powershellSingleQuote(path.resolve(destDir))}' -Force`;
  await powershell(cmd, 15 * 60 * 1000);
}

/** Wait until at least one process with the given name exists. */
async function waitForProcess(names, timeoutMs = 10000, intervalMs = 450) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const all = await listProcesses();
    const found = filterProcesses(all, names);
    if (found.length) return found;
    await sleep(intervalMs);
  }
  return [];
}

module.exports = {
  runFile,
  powershell,
  listProcesses,
  filterProcesses,
  getProcessStartTime,
  killPids,
  getUdpListeners,
  getSteamInfo,
  launchSteam,
  launchDetached,
  openFolder,
  extractZip,
  waitForProcess,
};
