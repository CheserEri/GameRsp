'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');
const { listFiles } = require('../sys/fsutil');
const { SpeedMeter } = require('./speed');

const fsp = fs.promises;
const APP_ID = 'GameRsp';
// 连接池要比并发上限大，否则多出来的并发会排队等 socket
const MAX_SOCKETS = 32;
// 小文件越多，单文件耗时里 HTTP 往返和开关文件占比越高，需要更多并发来填满带宽
const transferAgent = new http.Agent({
  keepAlive: true,
  maxSockets: MAX_SOCKETS,
  maxFreeSockets: MAX_SOCKETS,
  keepAliveMsecs: 30000,
});

// 按平均文件大小选择并发路数：大文件靠少量长连接跑满带宽，小文件靠多路并发掩盖单文件开销
function pickConcurrency(files, totalBytes) {
  const envConcurrency = Number(process.env.GAMERSP_CONCURRENCY) || 0;
  if (envConcurrency > 0) return Math.max(1, Math.min(MAX_SOCKETS, envConcurrency));
  const average = totalBytes / Math.max(1, files.length);
  if (average <= 512 * 1024) return 12;
  if (average <= 2 * 1024 * 1024) return 10;
  if (average <= 8 * 1024 * 1024) return 8;
  return 4;
}

// 读取 Steam 的 appmanifest，随传输一起发给接收端，对方写入清单后 Steam 才能识别为已安装
async function readSteamManifest(game) {
  if (!game || game.launcher !== 'steam' || !game.path) return null;
  const appId = String(game.appId || (game.meta && game.meta.appId) || '').trim();
  if (!/^\d{1,12}$/.test(appId)) return null;
  const candidates = [];
  if (game.meta && game.meta.manifestPath) candidates.push(String(game.meta.manifestPath));
  candidates.push(path.join(path.dirname(path.dirname(game.path)), `appmanifest_${appId}.acf`));
  for (const file of candidates) {
    try {
      const text = await fsp.readFile(file, 'utf8');
      if (text.length > 64 * 1024) continue;
      if (!new RegExp(`"appid"\\s+"${appId}"`).test(text)) continue;
      return { appId, text };
    } catch {
      // 清单不存在时跳过
    }
  }
  return null;
}

// 读取 Epic 的 .item 清单，随传输发给接收端，对方写入后 Epic 才能识别为已安装
async function readEpicManifest(game) {
  if (!game || game.launcher !== 'epic') return null;
  const appName = String(game.appId || '').trim();
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(appName)) return null;
  const programData = process.env.ProgramData || 'C:\\ProgramData';
  const dir = path.join(programData, 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests');
  const candidates = [];
  if (game.meta && game.meta.itemFile) candidates.push(path.join(dir, String(game.meta.itemFile)));
  candidates.push(path.join(dir, `${appName}.item`));
  for (const file of candidates) {
    try {
      const text = await fsp.readFile(file, 'utf8');
      if (text.length > 64 * 1024) continue;
      const data = JSON.parse(text);
      if (String(data.AppName || '').toLowerCase() !== appName.toLowerCase()) continue;
      return { appName: String(data.AppName), text };
    } catch {
      // 清单不存在或解析失败时跳过
    }
  }
  return null;
}

function requestJson({ host, port, path: reqPath, method = 'GET', body = null, timeout = 10000 }) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const headers = {};
    if (payload) {
      headers['Content-Type'] = 'application/json; charset=utf-8';
      headers['Content-Length'] = payload.length;
    }
    const req = http.request(
      { host, port, path: reqPath, method, headers, timeout, agent: transferAgent },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch {
            json = null;
          }
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve(json || {});
          } else {
            const error = new Error((json && json.error) || `HTTP ${res.statusCode}`);
            error.code = (json && json.code) || '';
            error.statusCode = res.statusCode;
            reject(error);
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('连接超时')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function ping(host, port, timeout = 1500) {
  const data = await requestJson({ host, port, path: '/api/ping', timeout });
  if (!data || data.app !== APP_ID) throw new Error('对方不是 GameRsp 客户端');
  return data;
}

function uploadFile({ host, port, id, file, onBytes, signal }) {
  return new Promise((resolve, reject) => {
    const reqPath = `/api/transfers/${id}/file?rel=${encodeURIComponent(file.rel)}`;
    const req = http.request(
      {
        host,
        port,
        path: reqPath,
        method: 'PUT',
        agent: transferAgent,
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Length': file.size,
          'X-File-Size': String(file.size),
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve();
            return;
          }
          let message = text;
          let code = '';
          try {
            const parsed = JSON.parse(text);
            message = parsed.error || text;
            code = parsed.code || '';
          } catch {
            // 保留原始文本
          }
          const error = new Error(message || `HTTP ${res.statusCode}`);
          error.code = code;
          error.statusCode = res.statusCode;
          reject(error);
        });
      }
    );

    req.setTimeout(120000, () => req.destroy(new Error('上传超时')));
    req.on('error', reject);

    const stream = fs.createReadStream(file.abs, { highWaterMark: 1024 * 1024 });
    const counter = new Transform({
      transform(chunk, _encoding, callback) {
        onBytes(chunk.length);
        callback(null, chunk);
      },
    });

    const onAbort = () => {
      stream.destroy(new Error('已取消'));
      req.destroy(new Error('已取消'));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    req.on('close', () => {
      if (signal) signal.removeEventListener('abort', onAbort);
    });

    pipeline(stream, counter, req).catch(reject);
  });
}

async function runPool(items, limit, worker) {
  let cursor = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      await worker(items[index], index);
    }
  });
  await Promise.all(workers);
}

async function cancel(host, port, id, reason = '') {
  try {
    await requestJson({
      host,
      port,
      path: `/api/transfers/${id}/cancel`,
      method: 'POST',
      // 失败中止时把真实原因带给接收端，避免对方只看到“对方取消了传输”
      body: reason ? { reason } : null,
      timeout: 3000,
    });
  } catch {
    // 取消失败不影响本地状态
  }
}

async function sendGame({ host, port, game, sourceDevice, clientId, signal, onProgress }) {
  const peer = await ping(host, port);
  if (!peer.receiveEnabled) throw new Error('目标设备未开启接收模式');

  const files = await listFiles(game.path);
  if (!files.length) throw new Error('游戏目录为空，无法发送');
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);

  const concurrency = pickConcurrency(files, totalBytes);

  const created = await requestJson({
    host,
    port,
    path: '/api/transfers',
    method: 'POST',
    body: {
      clientId: clientId || '',
      name: game.name,
      launcher: game.launcher,
      sourcePath: game.path,
      totalBytes,
      fileCount: files.length,
      sourceDevice: sourceDevice || '',
      steamManifest: await readSteamManifest(game),
      epicManifest: await readEpicManifest(game),
    },
    timeout: 15000,
  });
  const id = created.id;

  const check = await requestJson({
    host,
    port,
    path: `/api/transfers/${id}/check`,
    method: 'POST',
    body: { files: files.map((file) => ({ rel: file.rel, size: file.size })) },
    timeout: 30000,
  });
  const missing = Array.isArray(check.missing) ? check.missing : [];
  const missingSet = new Set(missing.map((item) => item.rel));
  const byRel = new Map(files.map((file) => [file.rel, file]));

  let bytesDone = Number(check.skippedBytes || 0);
  let filesDone = Number(check.skippedFiles || 0);
  let speed = 0;
  let lastEmitAt = Date.now();
  const meter = new SpeedMeter();
  meter.reset(bytesDone);

  const emitProgress = (payload) => onProgress({ clientId: clientId || '', ...payload });

  const report = (status, force = false) => {
    const now = Date.now();
    const elapsed = now - lastEmitAt;
    // 速度按 2.5 秒滑动窗口计算，固定 500ms 采样一次；
    // 小文件完成时的强制上报只复用上次速度，不重新采样，避免尖峰和闪烁
    if (elapsed >= 500) {
      speed = meter.sample(bytesDone, now);
      lastEmitAt = now;
      emitProgress({
        id,
        status,
        bytesDone,
        totalBytes,
        filesDone,
        fileCount: files.length,
        speed,
      });
      return;
    }
    if (force) {
      emitProgress({
        id,
        status,
        bytesDone,
        totalBytes,
        filesDone,
        fileCount: files.length,
        speed,
      });
    }
  };

  report('active', true);

  try {
    const queue = missing.filter((item) => missingSet.has(item.rel));
    await runPool(queue, concurrency, async (item) => {
      if (signal && signal.aborted) throw new Error('已取消');
      const file = byRel.get(item.rel);
      if (!file) return;

      let uploaded = 0;
      let attempts = 0;
      while (true) {
        if (signal && signal.aborted) throw new Error('已取消');
        try {
          await uploadFile({
            host,
            port,
            id,
            file,
            signal,
            onBytes: (count) => {
              uploaded += count;
              bytesDone += count;
              report('active');
            },
          });
          filesDone += 1;
          report('active');
          return;
        } catch (err) {
          if (signal && signal.aborted) throw err;
          // 接收端已取消/结束，重试也不会成功
          if (err.code === 'CANCELLED') throw err;
          bytesDone -= uploaded;
          uploaded = 0;
          meter.reset(bytesDone);
          attempts += 1;
          if (attempts >= 2) throw err;
        }
      }
    });

    if (signal && signal.aborted) throw new Error('已取消');

    await requestJson({
      host,
      port,
      path: `/api/transfers/${id}/complete`,
      method: 'POST',
      timeout: 30000,
    });
    emitProgress({
      id,
      status: 'done',
      bytesDone: Math.max(bytesDone, totalBytes),
      totalBytes,
      filesDone: files.length,
      fileCount: files.length,
      speed: 0,
    });
    return { id, clientId: clientId || '', destPath: created.destPath, skippedFiles: check.skippedFiles || 0 };
  } catch (err) {
    if ((signal && signal.aborted) || err.code === 'CANCELLED') {
      await cancel(host, port, id);
      emitProgress({
        id,
        status: 'cancelled',
        bytesDone,
        totalBytes,
        filesDone,
        fileCount: files.length,
        speed: 0,
      });
      throw new Error('已取消');
    }
    emitProgress({
      id,
      status: 'failed',
      bytesDone,
      totalBytes,
      filesDone,
      fileCount: files.length,
      speed: 0,
      error: err.message,
    });
    await cancel(host, port, id, err.message);
    throw err;
  }
}

module.exports = { ping, sendGame, cancel, APP_ID };
