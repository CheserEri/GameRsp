'use strict';

const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');
const {
  exists,
  safeRelative,
  resolveInside,
  sanitizeFolderName,
} = require('../sys/fsutil');
const { findReceiveRoot } = require('../games/receiveRoot');
const { SpeedMeter } = require('./speed');

const PROTOCOL = 1;
const APP_ID = 'GameRsp';
// 接收端看门狗：超过该时长没有任何字节写入，判定链路已断，避免任务长时间挂起
const STALL_TIMEOUT_MS = 90 * 1000;
const WATCHDOG_INTERVAL_MS = 10 * 1000;

function sendJson(res, code, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJson(req, limit = 64 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch (err) {
        reject(new Error('请求体不是合法 JSON'));
      }
    });
    req.on('error', reject);
  });
}

function normalizePeer(remote) {
  if (!remote) return '';
  return remote.replace(/^::ffff:/, '');
}

// 只接受来自发送端、结构正确且体积受限的 Steam 清单
function normalizeSteamManifest(value, launcher) {
  if (launcher !== 'steam' || !value || typeof value.text !== 'string') return null;
  const appId = String(value.appId || '').trim();
  if (!/^\d{1,12}$/.test(appId)) return null;
  if (value.text.length > 64 * 1024) return null;
  if (!new RegExp(`"appid"\\s+"${appId}"`).test(value.text)) return null;
  return { appId, text: value.text };
}

// 只接受来自发送端、结构正确且体积受限的 Epic 清单
function normalizeEpicManifest(value, launcher) {
  if (launcher !== 'epic' || !value || typeof value.text !== 'string') return null;
  const appName = String(value.appName || '').trim();
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(appName)) return null;
  if (value.text.length > 64 * 1024) return null;
  let data = null;
  try {
    data = JSON.parse(value.text);
  } catch {
    return null;
  }
  if (!data || String(data.AppName || '').toLowerCase() !== appName.toLowerCase()) return null;
  return { appName, data };
}

class TransferServer {
  constructor({ getSettings, onEvent, onFinished }) {
    this.getSettings = getSettings;
    this.onEvent = onEvent;
    this.onFinished = onFinished;
    this.sessions = new Map();
    this.server = null;
    this.port = 0;
  }

  async start(preferredPort) {
    const base = Number(preferredPort) || 24800;
    for (let offset = 0; offset < 10; offset += 1) {
      const port = base + offset;
      try {
        this.server = await this.listenOnce(port);
        this.port = port;
        return port;
      } catch (err) {
        if (err.code !== 'EADDRINUSE') throw err;
      }
    }
    throw new Error('24800-24809 端口均被占用，请在设置中更换端口');
  }

  listenOnce(port) {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        this.handle(req, res).catch((err) => {
          if (!res.headersSent) sendJson(res, 500, { error: err.message || '服务器内部错误' });
          else res.destroy();
        });
      });
      // 单个文件是一个长连接请求，超过 Node 默认 300s 会被强制中断，大文件必须关闭该限制
      server.requestTimeout = 0;
      // 小文件靠连接复用省掉 TCP 握手；默认 5s 空闲回收太短，多并发下会频繁重建连接
      server.keepAliveTimeout = 60000;
      server.headersTimeout = 65000;
      server.once('error', reject);
      server.listen(port, '0.0.0.0', () => {
        server.removeListener('error', reject);
        resolve(server);
      });
    });
  }

  async stop() {
    if (!this.server) return;
    const server = this.server;
    this.server = null;
    await new Promise((resolve) => {
      server.close(resolve);
      // 换端口/退出时主动断开进行中的连接，避免 close 一直等待上传结束导致保存设置卡住
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    });
  }

  list() {
    return [...this.sessions.values()].map((session) => this.toDto(session));
  }

  get(id) {
    return this.sessions.get(id);
  }

  cancelSession(id, reason = '本机取消了接收') {
    const session = this.sessions.get(id);
    if (session && session.status === 'active') {
      this.finish(session, 'cancelled', reason);
      return true;
    }
    return false;
  }

  toDto(session) {
    return {
      id: session.id,
      clientId: session.clientId || '',
      direction: 'receive',
      name: session.name,
      launcher: session.launcher,
      bytesDone: session.bytesDone,
      totalBytes: session.totalBytes,
      filesDone: session.filesDone,
      fileCount: session.fileCount,
      status: session.status,
      speed: session.speed || 0,
      startedAt: session.startedAt,
      finishedAt: session.finishedAt || 0,
      peer: session.peer,
      destPath: session.destPath,
      error: session.error || '',
    };
  }

  touch(session, force = false) {
    const now = Date.now();
    if (session._lastEmitAt == null) session._lastEmitAt = now;
    const elapsed = now - session._lastEmitAt;
    // 速度按 2.5 秒滑动窗口、500ms 采样一次；强制上报沿用上次速度
    if (elapsed >= 500) {
      if (session.speedMeter) {
        session.speed = session.speedMeter.sample(session.bytesDone, now);
      }
      session._lastEmitAt = now;
      this.onEvent(this.toDto(session));
      return;
    }
    if (force) this.onEvent(this.toDto(session));
  }

  finish(session, status, error = '') {
    // 同一个会话可能被多个并发上传的异常同时收尾，只有第一次生效，避免重复通知和状态互相覆盖
    if (session.status !== 'active') return false;
    if (session.watchdog) {
      clearInterval(session.watchdog);
      session.watchdog = null;
    }
    session.status = status;
    session.error = error;
    session.speed = 0;
    session.finishedAt = Date.now();
    // 取消/失败后立即断开仍在写入的连接，否则取消后文件仍会被写完
    if (status !== 'done') {
      // 失败/取消时只统计真正完成落盘的文件，避免重传字节让进度虚高
      session.bytesDone = session.completedBytes || 0;
      this.abortRequests(session);
    }
    this.onEvent(this.toDto(session));
    this.onFinished(this.toDto(session));
    return true;
  }

  startWatchdog(session) {
    const timer = setInterval(() => {
      if (session.status !== 'active') return;
      if (Date.now() - session.lastDataAt <= STALL_TIMEOUT_MS) return;
      this.finish(
        session,
        'failed',
        `接收停滞：${Math.round(STALL_TIMEOUT_MS / 1000)} 秒没有收到数据，可能是对端网络中断`
      );
    }, WATCHDOG_INTERVAL_MS);
    if (typeof timer.unref === 'function') timer.unref();
    session.watchdog = timer;
  }

  abortRequests(session) {
    for (const req of session.requests) {
      try {
        req.destroy();
      } catch {
        // 连接可能已经结束
      }
    }
    session.requests.clear();
  }

  resolveTargetDir(root, name) {
    const safe = sanitizeFolderName(name);
    let candidate = path.join(root, safe);
    if (!fs.existsSync(candidate)) return candidate;
    // 已存在且带 GameRsp 标记，视为同一款游戏的续传目录
    if (fs.existsSync(path.join(candidate, '.gamersp', 'manifest.json'))) return candidate;
    if (fs.existsSync(path.join(candidate, '.gamersp', 'session.json'))) return candidate;
    for (let index = 2; index < 100; index += 1) {
      candidate = path.join(root, `${safe} (${index})`);
      if (!fs.existsSync(candidate)) return candidate;
    }
    return path.join(root, `${safe} (${Date.now()})`);
  }

  async handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return sendJson(res, 400, { error: '非法路径' });
    }

    if (pathname === '/api/ping' && req.method === 'GET') {
      const settings = this.getSettings();
      return sendJson(res, 200, {
        app: APP_ID,
        protocol: PROTOCOL,
        version: 1,
        deviceName: settings.deviceName,
        port: this.port,
        platform: process.platform,
        receiveEnabled: Boolean(settings.receiveEnabled),
      });
    }

    if (pathname === '/api/transfers' && req.method === 'POST') {
      return this.createTransfer(req, res);
    }

    if (pathname === '/api/transfers' && req.method === 'GET') {
      return sendJson(res, 200, { transfers: this.list() });
    }

    const match = pathname.match(/^\/api\/transfers\/([A-Za-z0-9_-]+)\/(check|file|complete|cancel)$/);
    if (match) {
      const session = this.sessions.get(match[1]);
      if (!session) return sendJson(res, 404, { error: '传输任务不存在' });
      const action = match[2];
      if (action === 'check' && req.method === 'POST') return this.checkFiles(req, res, session);
      if (action === 'file' && req.method === 'PUT') return this.receiveFile(req, res, session, url);
      if (action === 'complete' && req.method === 'POST') return this.completeTransfer(req, res, session);
      if (action === 'cancel' && req.method === 'POST') return this.cancelTransfer(req, res, session);
    }

    return sendJson(res, 404, { error: '接口不存在' });
  }

  async createTransfer(req, res) {
    const settings = this.getSettings();
    if (!settings.receiveEnabled) {
      return sendJson(res, 409, { error: '目标设备未开启接收模式' });
    }
    const body = await readJson(req);
    const name = String(body.name || '').trim();
    if (!name) return sendJson(res, 400, { error: '缺少游戏名称' });
    // 目录名优先用源目录名（与启动器一致），避免显示名为中文时两台机器的目录名不一致
    const folderName =
      String(body.folderName || '').trim() ||
      (body.sourcePath ? path.basename(String(body.sourcePath)) : '') ||
      name;

    // 优先落到本机对应启动器的游戏目录（Steam 库的 steamapps/common 等），
    // 没装对应启动器或目录不可写时，回落到设置里的接收目录
    const launcher = String(body.launcher || 'custom');
    const launcherRoot = await findReceiveRoot(launcher);
    const roots = [];
    if (launcherRoot) roots.push(launcherRoot);
    const fallbackDir = String(settings.receiveDir || '');
    const duplicated = roots.some(
      (root) => path.resolve(root).toLowerCase() === path.resolve(fallbackDir || '.').toLowerCase()
    );
    if (fallbackDir && !duplicated) roots.push(fallbackDir);

    let destPath = '';
    let lastError = null;
    for (const root of roots) {
      try {
        await fsp.mkdir(root, { recursive: true });
        const target = this.resolveTargetDir(root, folderName);
        await fsp.mkdir(target, { recursive: true });
        destPath = target;
        break;
      } catch (err) {
        lastError = err;
      }
    }
    if (!destPath) {
      return sendJson(res, 500, {
        error: `接收目录不可用: ${lastError ? lastError.message : '未配置接收目录'}`,
      });
    }

    // 先落一个会话标记，应用中途退出后再次发送仍能复用同一目录续传
    try {
      const metaDir = path.join(destPath, '.gamersp');
      await fsp.mkdir(metaDir, { recursive: true });
      await fsp.writeFile(
        path.join(metaDir, 'session.json'),
        JSON.stringify(
          {
            app: APP_ID,
            name,
            launcher: body.launcher || '',
            sourcePath: body.sourcePath || '',
            sourceDevice: body.sourceDevice || '',
            startedAt: Date.now(),
          },
          null,
          2
        ),
        'utf8'
      );
    } catch {
      // 标记写入失败不影响本次传输
    }

    const session = {
      id: `r_${crypto.randomUUID()}`,
      direction: 'receive',
      clientId: String(body.clientId || ''),
      name,
      launcher,
      sourcePath: String(body.sourcePath || ''),
      sourceDevice: String(body.sourceDevice || ''),
      steamManifest: normalizeSteamManifest(body.steamManifest, launcher),
      epicManifest: normalizeEpicManifest(body.epicManifest, launcher),
      peer: normalizePeer(req.socket.remoteAddress),
      destPath,
      totalBytes: Number(body.totalBytes || 0),
      fileCount: Number(body.fileCount || 0),
      bytesDone: 0,
      filesDone: 0,
      status: 'active',
      speed: 0,
      startedAt: Date.now(),
      finishedAt: 0,
      error: '',
      requests: new Set(),
      speedMeter: new SpeedMeter(),
      dirs: new Set(),
      lastDataAt: Date.now(),
      completedBytes: 0,
      watchdog: null,
    };
    this.sessions.set(session.id, session);
    this.startWatchdog(session);
    this.onEvent(this.toDto(session));
    return sendJson(res, 200, { id: session.id, destPath });
  }

  async checkFiles(req, res, session) {
    // 校验大量文件期间没有数据写入，先刷新时间避免被看门狗误判
    session.lastDataAt = Date.now();
    const body = await readJson(req);
    const files = Array.isArray(body.files) ? body.files : [];
    const results = new Array(files.length);
    let cursor = 0;
    const workers = Array.from({ length: Math.min(16, files.length) }, async () => {
      while (true) {
        const index = cursor;
        cursor += 1;
        if (index >= files.length) return;
        const item = files[index];
        const rel = safeRelative(item && item.rel);
        if (!rel) {
          results[index] = null;
          continue;
        }
        const size = Number(item.size || 0);
        const abs = resolveInside(session.destPath, rel);
        if (!abs) {
          results[index] = null;
          continue;
        }
        let matched = false;
        try {
          const stat = await fsp.stat(abs);
          matched = stat.isFile() && stat.size === size;
        } catch {
          matched = false;
        }
        results[index] = { rel, size, matched };
      }
    });
    await Promise.all(workers);

    const missing = [];
    let skippedBytes = 0;
    let skippedFiles = 0;
    for (const result of results) {
      if (!result) continue;
      if (result.matched) {
        skippedBytes += result.size;
        skippedFiles += 1;
      } else {
        missing.push({ rel: result.rel, size: result.size });
      }
    }
    session.bytesDone = skippedBytes;
    session.completedBytes = skippedBytes;
    session.filesDone = skippedFiles;
    session.lastDataAt = Date.now();
    if (session.speedMeter) session.speedMeter.reset(session.bytesDone);
    session.speed = 0;
    this.onEvent(this.toDto(session));
    return sendJson(res, 200, { missing, skippedBytes, skippedFiles });
  }

  async receiveFile(req, res, session, url) {
    if (session.status !== 'active') {
      const cancelled = session.status === 'cancelled';
      return sendJson(res, 409, {
        error: cancelled ? '传输已被取消或已结束' : session.error || '当前任务已失败',
        code: cancelled ? 'CANCELLED' : 'FAILED',
      });
    }
    const rel = safeRelative(url.searchParams.get('rel'));
    if (!rel) return sendJson(res, 400, { error: '非法文件路径' });
    const abs = resolveInside(session.destPath, rel);
    if (!abs) return sendJson(res, 400, { error: '文件路径越界' });

    const parentDir = path.dirname(abs);
    if (!session.dirs.has(parentDir)) {
      await fsp.mkdir(parentDir, { recursive: true });
      session.dirs.add(parentDir);
    }
    let lastTouch = 0;
    let received = 0;
    const server = this;
    session.requests.add(req);

    const counter = new Transform({
      transform(chunk, _encoding, callback) {
        received += chunk.length;
        session.bytesDone += chunk.length;
        const now = Date.now();
        session.lastDataAt = now;
        if (now - lastTouch > 500) {
          lastTouch = now;
          server.touch(session);
        }
        callback(null, chunk);
      },
    });

    try {
      // 直接写入目标文件：海量小文件时临时文件 + rename 会多一次元数据操作和杀软扫描，
      // 吞吐明显下降；完整性由发送端的大小校验保证，失败时删除半成品
      await pipeline(req, counter, fs.createWriteStream(abs, { highWaterMark: 1024 * 1024 }));
      session.completedBytes += received;
      session.filesDone += 1;
      this.touch(session);
      return sendJson(res, 200, { ok: true, rel });
    } catch (err) {
      // 本次上传失败的字节没有落盘，回退进度，避免重试后接收端进度虚高；
      // 会话已经失败/取消时进度已按落盘结果结算，不能再回退
      if (session.status === 'active') {
        session.bytesDone = Math.max(0, session.bytesDone - received);
        if (session.speedMeter) session.speedMeter.reset(session.bytesDone);
      }
      try {
        await fsp.unlink(abs);
      } catch {
        // 文件可能已不存在
      }
      if (session.status === 'active') {
        if (req.destroyed) this.finish(session, 'cancelled', '对方中断了传输');
        else this.finish(session, 'failed', `写入失败: ${err.message}`);
      }
      if (!res.headersSent && !res.destroyed) {
        const cancelled = session.status === 'cancelled';
        return sendJson(res, cancelled ? 409 : 500, {
          error: cancelled ? '传输已被取消或已结束' : `写入失败: ${err.message}`,
          code: cancelled ? 'CANCELLED' : 'FAILED',
        });
      }
      return res.destroy();
    } finally {
      session.requests.delete(req);
    }
  }

  // 把发送端带来的 appmanifest 写入本机 Steam 库，Steam 重新扫描后即可识别为已安装
  async writeSteamManifest(session) {
    const manifest = session.steamManifest;
    if (!manifest) return;
    const commonDir = path.dirname(session.destPath);
    const steamapps = path.dirname(commonDir);
    if (path.basename(commonDir).toLowerCase() !== 'common') return;
    if (path.basename(steamapps).toLowerCase() !== 'steamapps') return;
    const installDir = path.basename(session.destPath);
    let text = manifest.text;
    text = text.replace(
      /("installdir"\s*)"[^"]*"/i,
      (_match, prefix) => `${prefix}"${installDir.replace(/"/g, '')}"`
    );
    text = text.replace(
      /("SizeOnDisk"\s*)"[^"]*"/i,
      `$1"${Math.max(0, Number(session.totalBytes) || 0)}"`
    );
    text = text.replace(/("StateFlags"\s*)"?[^"\r\n]*"?/i, '$1"4"');
    text = text.replace(/^\s*"LastOwner"\s*"[^"]*"\s*\r?\n/gim, '');
    text = text.replace(/("StagingPath"\s*)"[^"]*"/i, '$1""');
    const file = path.join(steamapps, `appmanifest_${manifest.appId}.acf`);
    const tmp = `${file}.gamersp-tmp`;
    await fsp.writeFile(tmp, text, 'utf8');
    await fsp.rename(tmp, file);
  }

  // 把发送端的 Epic 清单写入本机，并同步 LauncherInstalled.dat，Epic 重启后即可识别
  async writeEpicManifest(session) {
    const manifest = session.epicManifest;
    if (!manifest) return;
    const programData = process.env.ProgramData || 'C:\\ProgramData';
    const manifestsDir = path.join(programData, 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests');
    if (!fs.existsSync(manifestsDir)) return;
    // 清单里 ManifestLocation / CompleteManifestPath / StagingLocation 等字段记录的是发送端路径，
    // 只改 InstallLocation 会让 Epic 找不到本机 manifest，进而判定需要修复并重新下载
    const sourceRoot = String(session.sourcePath || manifest.data.InstallLocation || '').replace(/[\\/]+$/, '');
    const destRoot = String(session.destPath || '').replace(/[\\/]+$/, '');
    const rewritePath = (value) => {
      if (typeof value !== 'string' || !sourceRoot || !destRoot) return value;
      const prefix = sourceRoot.toLowerCase();
      const current = value.toLowerCase();
      if (current === prefix) return destRoot;
      if (current.startsWith(`${prefix}\\`) || current.startsWith(`${prefix}/`)) {
        return destRoot + value.slice(sourceRoot.length);
      }
      return value;
    };
    const data = {};
    for (const [key, value] of Object.entries(manifest.data)) {
      data[key] = Array.isArray(value) ? value.map(rewritePath) : rewritePath(value);
    }
    data.InstallLocation = destRoot;
    data.InstallSize = Math.max(0, Number(session.totalBytes) || 0);
    const file = path.join(manifestsDir, `${manifest.appName}.item`);
    const tmp = `${file}.gamersp-tmp`;
    await fsp.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
    await fsp.rename(tmp, file);

    const installedFile = path.join(programData, 'Epic', 'UnrealEngineLauncher', 'LauncherInstalled.dat');
    if (!fs.existsSync(installedFile)) return;
    let installed = { InstallationList: [] };
    try {
      installed = JSON.parse(await fsp.readFile(installedFile, 'utf8'));
    } catch {
      installed = { InstallationList: [] };
    }
    const list = Array.isArray(installed.InstallationList) ? installed.InstallationList : [];
    const entry = {
      InstallLocation: session.destPath,
      AppName: manifest.appName,
      AppVersion: String(data.AppVersionString || data.AppVersion || ''),
    };
    installed.InstallationList = [
      ...list.filter(
        (item) => String((item && item.AppName) || '').toLowerCase() !== manifest.appName.toLowerCase()
      ),
      entry,
    ];
    const installedTmp = `${installedFile}.gamersp-tmp`;
    await fsp.writeFile(installedTmp, JSON.stringify(installed, null, 2), 'utf8');
    await fsp.rename(installedTmp, installedFile);
  }

  async completeTransfer(req, res, session) {
    // 已取消/失败的会话不能被收尾请求重新改写成完成
    if (session.status !== 'active') {
      const cancelled = session.status === 'cancelled';
      return sendJson(res, 409, {
        error: cancelled ? '传输已被取消或已结束' : session.error || '当前任务已失败',
        code: cancelled ? 'CANCELLED' : 'FAILED',
      });
    }
    try {
      const metaDir = path.join(session.destPath, '.gamersp');
      await fsp.mkdir(metaDir, { recursive: true });
      const manifest = {
        app: APP_ID,
        protocol: PROTOCOL,
        name: session.name,
        launcher: session.launcher,
        sourcePath: session.sourcePath,
        sourceDevice: session.sourceDevice,
        receivedAt: Date.now(),
        totalBytes: session.totalBytes,
        fileCount: session.fileCount,
        destPath: session.destPath,
      };
      await fsp.writeFile(
        path.join(metaDir, 'manifest.json'),
        JSON.stringify(manifest, null, 2),
        'utf8'
      );
      try {
        await this.writeSteamManifest(session);
      } catch {
        // 清单写入失败不影响传输结果，文件仍已完整落地
      }
      try {
        await this.writeEpicManifest(session);
      } catch {
        // Epic 未安装或清单写入失败时忽略
      }
      this.finish(session, 'done');
      return sendJson(res, 200, { ok: true, destPath: session.destPath });
    } catch (err) {
      this.finish(session, 'failed', `收尾失败: ${err.message}`);
      return sendJson(res, 500, { error: err.message });
    }
  }

  async cancelTransfer(req, res, session) {
    if (session.status === 'active') {
      // 新版发送端会把真实失败原因带过来；旧版只有取消，没有请求体
      let reason = '';
      try {
        const body = await readJson(req);
        reason = String(body.reason || '').trim().slice(0, 200);
      } catch {
        reason = '';
      }
      if (reason) this.finish(session, 'failed', `发送端失败：${reason}`);
      else this.finish(session, 'cancelled', '对方取消了传输');
    }
    return sendJson(res, 200, { ok: true });
  }
}

module.exports = { TransferServer, APP_ID, PROTOCOL };
