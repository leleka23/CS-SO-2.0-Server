'use strict';

const dgram = require('dgram');

const SERVERDATA_AUTH = 3;
const SERVERDATA_AUTH_RESPONSE = 2;
const SERVERDATA_EXECCOMMAND = 2;
const SERVERDATA_RESPONSE_VALUE = 0;

function encodePacket(id, type, body) {
  const payload = Buffer.from(String(body), 'utf8');
  const buf = Buffer.alloc(4 + 4 + 4 + payload.length + 2);
  buf.writeInt32LE(4 + 4 + payload.length + 2, 0);
  buf.writeInt32LE(id | 0, 4);
  buf.writeInt32LE(type | 0, 8);
  payload.copy(buf, 12);
  buf.writeUInt8(0, 12 + payload.length);
  buf.writeUInt8(0, 13 + payload.length);
  return buf;
}

function decodePacket(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  const size = buf.readInt32LE(0);
  if (size < 10 || buf.length < size + 4) return null;
  const id = buf.readInt32LE(4);
  const type = buf.readInt32LE(8);
  let body = buf.subarray(12, 4 + size - 2).toString('utf8');
  body = body.replace(/\0+$/g, '');
  return { id, type, body };
}

class RconError extends Error {
  constructor(message, code = 'RCON_ERROR') {
    super(message);
    this.code = code;
  }
}

/**
 * Minimal Source RCON client. Serializes all requests over one UDP socket.
 */
class RconClient {
  constructor({ host = '127.0.0.1', port, password, timeout = 4000, quiet = 220 } = {}) {
    this.host = host;
    this.port = Number(port);
    this.password = String(password ?? '');
    this.timeout = timeout;
    this.quiet = quiet;
    this.socket = null;
    this.authed = false;
    this.awaiting = null;
    this.queue = Promise.resolve();
    this.nextId = Math.floor(Math.random() * 100000) + 1;
    this.closed = false;
  }

  _newId() {
    this.nextId = (this.nextId + 1) % 2147483000;
    if (this.nextId === 0) this.nextId = 1;
    return this.nextId;
  }

  _ensureSocket() {
    if (this.closed) throw new RconError('RCON-клиент закрыт', 'RCON_CLOSED');
    if (this.socket) return this.socket;
    const socket = dgram.createSocket('udp4');
    socket.on('message', (msg) => this._onMessage(msg));
    socket.on('error', (err) => this._fail(new RconError(`Ошибка RCON: ${err.message}`, 'RCON_SOCKET')));
    this.socket = socket;
    return socket;
  }

  _onMessage(msg) {
    const packet = decodePacket(msg);
    if (!packet || !this.awaiting) return;
    const pending = this.awaiting;

    if (pending.kind === 'auth') {
      // Source servers first send an empty SERVERDATA_RESPONSE_VALUE with the
      // same id, then SERVERDATA_AUTH_RESPONSE (id -1 on wrong password).
      if (packet.type === SERVERDATA_RESPONSE_VALUE) return;
      if (packet.type !== SERVERDATA_AUTH_RESPONSE) return;
      clearTimeout(pending.timer);
      this.awaiting = null;
      if (packet.id === pending.id) {
        this.authed = true;
        pending.resolve(true);
      } else {
        this.authed = false;
        pending.reject(new RconError('Неверный пароль RCON', 'RCON_AUTH_FAILED'));
      }
      return;
    }

    if (packet.id !== pending.id) return;

    if (pending.kind === 'exec') {
      pending.chunks.push(packet.body);
      clearTimeout(pending.timer);
      pending.timer = setTimeout(() => {
        this.awaiting = null;
        pending.resolve(pending.chunks.join(''));
      }, this.quiet);
    }
  }

  _fail(err) {
    const pending = this.awaiting;
    this.awaiting = null;
    this.authed = false;
    if (pending) {
      clearTimeout(pending.timer);
      pending.reject(err);
    }
    if (this.socket) {
      try { this.socket.close(); } catch { /* ignore */ }
      this.socket = null;
    }
  }

  _enqueue(fn) {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  _authRaw(timeout = this.timeout) {
    if (this.authed) return Promise.resolve(true);
    const socket = this._ensureSocket();
    return new Promise((resolve, reject) => {
      const id = this._newId();
      const timer = setTimeout(() => {
        this.awaiting = null;
        this.authed = false;
        reject(new RconError('RCON не отвечает на авторизацию', 'RCON_AUTH_TIMEOUT'));
      }, timeout);
      this.awaiting = { kind: 'auth', id, resolve, reject, timer };
      const packet = encodePacket(id, SERVERDATA_AUTH, this.password);
      socket.send(packet, this.port, this.host, (err) => {
        if (err) this._fail(new RconError(`Не удалось отправить RCON-пакет: ${err.message}`, 'RCON_SEND'));
      });
    });
  }

  _execRaw(command, timeout = this.timeout) {
    const socket = this._ensureSocket();
    return new Promise((resolve, reject) => {
      const id = this._newId();
      const timer = setTimeout(() => {
        this.awaiting = null;
        reject(new RconError('RCON не ответил на команду', 'RCON_TIMEOUT'));
      }, timeout);
      this.awaiting = { kind: 'exec', id, resolve, reject, timer, chunks: [] };
      const packet = encodePacket(id, SERVERDATA_EXECCOMMAND, command);
      socket.send(packet, this.port, this.host, (err) => {
        if (err) this._fail(new RconError(`Не удалось отправить RCON-команду: ${err.message}`, 'RCON_SEND'));
      });
    });
  }

  async exec(command, { timeout } = {}) {
    if (!command || !String(command).trim()) throw new RconError('Пустая RCON-команда', 'RCON_EMPTY');
    const limit = timeout || this.timeout;
    return this._enqueue(async () => {
      await this._authRaw(limit);
      return this._execRaw(String(command), limit);
    });
  }

  close() {
    this.closed = true;
    this.authed = false;
    if (this.awaiting) {
      clearTimeout(this.awaiting.timer);
      this.awaiting.reject(new RconError('RCON-клиент закрыт', 'RCON_CLOSED'));
      this.awaiting = null;
    }
    if (this.socket) {
      try { this.socket.close(); } catch { /* ignore */ }
      this.socket = null;
    }
  }
}

module.exports = { RconClient, RconError, encodePacket, decodePacket };
