'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const { Settings } = require('./lib/settings');
const { scanAll } = require('./lib/games');
const { TransferServer } = require('./lib/transfer/server');
const { ping, sendGame } = require('./lib/transfer/client');
const { History } = require('./lib/history');
const { Discovery } = require('./lib/discovery');
const { getLauncherIcons } = require('./lib/launchers');
const mihoyo = require('./lib/games/mihoyo');

const APP_VERSION = '0.1.9';

let win = null;
let settings = null;
let server = null;
let discovery = null;
let launcherIcons = {};
let history = null;
let serverError = '';
let scanCache = { at: 0, data: null };

const sendTransfers = new Map();
const abortControllers = new Map();

function readArg(name) {
  const prefixed = `${name}=`;
  const hit = process.argv.find((arg) => arg === name || arg.startsWith(prefixed));
  if (!hit) return null;
  return hit.startsWith(prefixed) ? hit.slice(prefixed.length) : '';
}

const shotArg = readArg('--screenshot');
const isShot = process.argv.some((arg) => arg === '--screenshot' || arg.startsWith('--screenshot='));
const shotView = readArg('--view') || 'device';
const shotWait = Number(readArg('--wait') || 5000);
const shotPath = shotArg ? path.resolve(process.cwd(), shotArg) : path.join(process.cwd(), 'screenshot.png');

function localIps() {
  const list = [];
  for (const group of Object.values(os.networkInterfaces())) {
    for (const item of group || []) {
      if (!item || item.family !== 'IPv4' || item.internal) continue;
      // 过滤 Clash/Meta 等虚拟网卡使用的保留网段
      if (item.address.startsWith('198.18.') || item.address.startsWith('198.19.')) continue;
      list.push(item.address);
    }
  }
  list.sort((a, b) => {
    const score = (ip) => (ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : ip.startsWith('172.') ? 2 : 3);
    return score(a) - score(b);
  });
  return list;
}

function broadcast(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function toSendDto(record) {
  return {
    id: record.id,
    direction: 'send',
    name: record.name,
    launcher: record.launcher,
    bytesDone: record.bytesDone || 0,
    totalBytes: record.totalBytes || 0,
    filesDone: record.filesDone || 0,
    fileCount: record.fileCount || 0,
    status: record.status,
    speed: record.speed || 0,
    startedAt: record.startedAt || 0,
    finishedAt: record.finishedAt || 0,
    peer: record.peer || '',
    destPath: record.destPath || '',
    path: record.path || '',
    appId: record.appId || '',
    error: record.error || '',
  };
}

function upsertSend(payload) {
  const key = payload.clientId || payload.id;
  if (!key) return;
  const record = sendTransfers.get(key) || {
    id: key,
    direction: 'send',
    name: '',
    launcher: '',
    bytesDone: 0,
    totalBytes: 0,
    filesDone: 0,
    fileCount: 0,
    status: 'preparing',
    speed: 0,
    startedAt: Date.now(),
    finishedAt: 0,
    peer: '',
    destPath: '',
    error: '',
  };
  const fields = ['status', 'bytesDone', 'totalBytes', 'filesDone', 'fileCount', 'speed', 'error', 'name', 'launcher', 'peer', 'destPath'];
  for (const field of fields) {
    if (payload[field] !== undefined) record[field] = payload[field];
  }
  if (payload.status === 'done' || payload.status === 'failed' || payload.status === 'cancelled') {
    record.finishedAt = record.finishedAt || Date.now();
  }
  sendTransfers.set(key, record);
  broadcast('transfer:update', toSendDto(record));

  if (['done', 'failed', 'cancelled'].includes(record.status)) {
    history.add(toSendDto(record));
    sendTransfers.delete(key);
    abortControllers.delete(key);
    broadcast('transfer:finished', toSendDto(record));
  }
}

function startSend({ game, ip, port }) {
  if (!game || !game.path) return { ok: false, error: '游戏信息不完整' };
  if (!ip || !Number.isInteger(port)) return { ok: false, error: '目标地址无效' };
  if (!fs.existsSync(game.path)) return { ok: false, error: '游戏目录已不存在' };

  const clientId = `s_${crypto.randomUUID()}`;
  const controller = new AbortController();
  abortControllers.set(clientId, controller);
  const record = {
    id: clientId,
    direction: 'send',
    name: game.name,
    launcher: game.launcher,
    path: game.path,
    appId: game.appId || '',
    bytesDone: 0,
    totalBytes: game.sizeBytes || 0,
    filesDone: 0,
    fileCount: 0,
    status: 'preparing',
    speed: 0,
    startedAt: Date.now(),
    finishedAt: 0,
    peer: ip,
    destPath: '',
    error: '',
  };
  sendTransfers.set(clientId, record);
  broadcast('transfer:update', toSendDto(record));

  sendGame({
    host: ip,
    port,
    game,
    sourceDevice: settings.get().deviceName,
    clientId,
    signal: controller.signal,
    onProgress: (progress) => {
      upsertSend({ ...progress, name: game.name, launcher: game.launcher, peer: ip });
    },
  }).catch((err) => {
    if (!sendTransfers.has(clientId)) return;
    upsertSend({
      clientId,
      name: game.name,
      launcher: game.launcher,
      peer: ip,
      status: controller.signal.aborted ? 'cancelled' : 'failed',
      error: err.message,
      bytesDone: record.bytesDone,
      totalBytes: record.totalBytes,
      filesDone: record.filesDone,
      fileCount: record.fileCount,
      speed: 0,
    });
  });

  return { ok: true, clientId };
}

async function getGames(force = false) {
  if (!force && scanCache.data && Date.now() - scanCache.at < 30000) return scanCache.data;
  const data = await scanAll(settings.get());
  scanCache = { at: Date.now(), data };
  return data;
}

function registerIpc() {
  ipcMain.handle('app:info', () => ({
    deviceName: settings.get().deviceName,
    hostname: os.hostname(),
    localIps: localIps(),
    port: server ? server.port : 0,
    peerIp: settings.get().peerIp,
    peerPort: settings.get().peerPort,
    receiveEnabled: Boolean(settings.get().receiveEnabled),
    receiveDir: settings.get().receiveDir,
    platform: process.platform,
    appVersion: APP_VERSION,
    serverError,
    launcherIcons,
    userData: app.getPath('userData'),
  }));

  ipcMain.handle('settings:get', () => ({
    ...settings.get(),
    activePort: server ? server.port : 0,
    localIps: localIps(),
  }));

  ipcMain.handle('settings:save', async (_event, patch = {}) => {
    const before = settings.get().port;
    const next = {};
    for (const key of ['deviceName', 'peerIp', 'peerPort', 'port', 'receiveEnabled', 'receiveDir']) {
      if (patch[key] !== undefined) next[key] = patch[key];
    }
    if (next.deviceName !== undefined) next.deviceName = String(next.deviceName).trim() || os.hostname();
    if (next.peerIp !== undefined) next.peerIp = String(next.peerIp).trim();
    if (next.port !== undefined) {
      const port = Number(next.port);
      if (!Number.isInteger(port) || port < 1024 || port > 65535) {
        return { ok: false, error: '端口需在 1024-65535 之间' };
      }
      next.port = port;
    }
    if (next.peerPort !== undefined) {
      const peerPort = Number(next.peerPort);
      if (!Number.isInteger(peerPort) || peerPort < 1024 || peerPort > 65535) {
        return { ok: false, error: '目标端口需在 1024-65535 之间' };
      }
      next.peerPort = peerPort;
    }
    if (next.receiveDir !== undefined) {
      try {
        fs.mkdirSync(next.receiveDir, { recursive: true });
      } catch (err) {
        return { ok: false, error: `接收目录不可用: ${err.message}` };
      }
    }
    settings.set(next);

    if (next.port !== undefined && next.port !== before) {
      try {
        await server.stop();
        const actual = await server.start(next.port);
        settings.set({ activePort: actual });
        serverError = '';
      } catch (err) {
        serverError = err.message;
        return { ok: false, error: err.message };
      }
    }
    if (discovery) discovery.announce('announce');
    return {
      ok: true,
      settings: { ...settings.get(), activePort: server ? server.port : 0, localIps: localIps() },
    };
  });

  ipcMain.handle('discovery:list', () => (discovery ? discovery.list() : []));
  ipcMain.handle('launcher:icons', () => launcherIcons);

  ipcMain.handle('games:scan', async (_event, force = false) => {
    const data = await getGames(Boolean(force));
    return { ok: true, games: data.games, errors: data.errors };
  });

  ipcMain.handle('games:addCustom', (_event, payload = {}) => {
    const name = String(payload.name || '').trim();
    const target = String(payload.path || '').trim();
    if (!target) return { ok: false, error: '请选择游戏目录' };
    let stat;
    try {
      stat = fs.statSync(target);
    } catch {
      return { ok: false, error: '目录不存在或无法访问' };
    }
    if (!stat.isDirectory()) return { ok: false, error: '请选择文件夹而不是文件' };
    const entry = {
      id: `custom_${crypto.randomUUID()}`,
      name: name || path.basename(target),
      path: path.resolve(target),
      addedAt: Date.now(),
    };
    settings.set({ customGames: [...(settings.get().customGames || []), entry] });
    scanCache.data = null;
    return { ok: true, game: entry };
  });

  ipcMain.handle('games:removeCustom', (_event, id) => {
    const list = (settings.get().customGames || []).filter((item) => item.id !== id);
    settings.set({ customGames: list });
    scanCache.data = null;
    return { ok: true };
  });

  ipcMain.handle('dialog:pickFolder', async (_event, options = {}) => {
    const result = await dialog.showOpenDialog(win, {
      title: options.title || '选择文件夹',
      defaultPath: options.defaultPath || undefined,
      properties: ['openDirectory'],
    });
    if (result.canceled || !result.filePaths.length) return { ok: false, canceled: true };
    return { ok: true, path: result.filePaths[0] };
  });

  ipcMain.handle('peer:ping', async (_event, payload = {}) => {
    try {
      const data = await ping(payload.ip, Number(payload.port), 1800);
      return { ok: true, peer: data };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('transfer:send', async (_event, payload = {}) => {
    return startSend({
      game: payload.game,
      ip: String(payload.ip || '').trim(),
      port: Number(payload.port),
    });
  });

  // 从历史记录重新发起同一款游戏，接收端会按文件大小跳过已完成部分
  ipcMain.handle('transfer:resume', async (_event, payload = {}) => {
    const entry = history ? history.get(String(payload.id || '')) : null;
    if (!entry || entry.direction !== 'send') return { ok: false, error: '只能续传本机发送的任务' };

    // 旧版历史没有记录源目录，按游戏名和启动器重新扫描定位一次
    let game = entry.path
      ? { name: entry.name, launcher: entry.launcher, path: entry.path, appId: entry.appId || '' }
      : null;
    if (!game) {
      try {
        const data = await getGames();
        const match = (data.games || []).find(
          (item) => item.name === entry.name && (!entry.launcher || item.launcher === entry.launcher)
        );
        if (match) game = match;
      } catch {
        // 扫描失败时按缺少源目录处理
      }
    }
    if (!game || !game.path) return { ok: false, error: '找不到该游戏的源目录，无法续传' };
    if (!fs.existsSync(game.path)) return { ok: false, error: '源游戏目录已不存在' };

    const ip = String(entry.peer || settings.get().peerIp || '').trim();
    if (!ip) return { ok: false, error: '该记录缺少目标设备地址' };
    const port = Number(settings.get().peerPort) || 24800;
    const busy = [...sendTransfers.values()].some(
      (item) => item.path === game.path && item.peer === ip
    );
    if (busy) return { ok: false, error: '该游戏正在传输中' };
    return startSend({ game, ip, port });
  });

  ipcMain.handle('transfer:cancel', (_event, payload = {}) => {
    const id = String(payload.id || '');
    const controller = abortControllers.get(id);
    if (controller) {
      controller.abort();
      return { ok: true };
    }
    if (server && server.cancelSession(id)) return { ok: true };
    return { ok: false, error: '任务不存在或已经结束' };
  });

  ipcMain.handle('transfer:list', () => ({
    active: [
      ...[...sendTransfers.values()].map(toSendDto),
      ...(server ? server.list().filter((item) => item.status === 'active') : []),
    ],
    history: history ? history.list() : [],
  }));

  ipcMain.handle('history:clear', () => {
    if (history) history.clear();
    return { ok: true };
  });

  ipcMain.handle('shell:openPath', async (_event, target) => {
    if (!target) return { ok: false, error: '路径为空' };
    const result = await shell.openPath(String(target));
    return result ? { ok: false, error: result } : { ok: true };
  });

  ipcMain.handle('launcher:open', async (_event, name) => {
    if (name !== 'mihoyo') return { ok: false, error: '暂不支持该启动器' };
    const exe = await mihoyo.findLauncherExe();
    if (!exe) return { ok: false, error: '未找到米哈游启动器' };
    try {
      spawn(exe, [], { detached: true, stdio: 'ignore' }).unref();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.on('window:minimize', () => win && win.minimize());
  ipcMain.on('window:toggleMax', () => {
    if (!win) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.on('window:close', () => win && win.close());
}

function createWindow() {
  win = new BrowserWindow({
    width: 1240,
    height: 800,
    minWidth: 1040,
    minHeight: 680,
    frame: false,
    show: !isShot,
    backgroundColor: '#f3f4f6',
    title: 'GameRsp',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
    },
  });

  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  const query = {};
  if (isShot) query.shot = '1';
  if (readArg('--mock') !== null) query.mock = '1';
  if (shotView) query.view = shotView;
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'), { query });

  win.on('maximize', () => broadcast('window:maximized', true));
  win.on('unmaximize', () => broadcast('window:maximized', false));
  win.on('closed', () => {
    win = null;
  });

  if (isShot) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const image = await win.webContents.capturePage();
          fs.writeFileSync(shotPath, image.toPNG());
          console.log(`[screenshot] ${shotPath}`);
        } catch (err) {
          console.error('[screenshot] failed', err);
        }
        app.quit();
      }, Number.isFinite(shotWait) ? shotWait : 5000);
    });
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock && !isShot) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(async () => {
    settings = new Settings();
    history = new History(app.getPath('userData'));
    server = new TransferServer({
      getSettings: () => settings.get(),
      onEvent: (dto) => broadcast('transfer:update', dto),
      onFinished: (dto) => {
        history.add(dto);
        broadcast('transfer:finished', dto);
      },
    });
    try {
      const actual = await server.start(settings.get().port);
      settings.set({ activePort: actual });
    } catch (err) {
      serverError = err.message;
      console.error('传输服务启动失败:', err);
    }

    discovery = new Discovery({
      getSettings: () => settings.get(),
      getPort: () => (server ? server.port : 0),
    });
    discovery.on('update', (peers) => broadcast('discovery:update', peers));
    try {
      await discovery.start();
    } catch (err) {
      console.error('设备发现服务启动失败:', err);
    }

    registerIpc();
    createWindow();

    getLauncherIcons()
      .then((icons) => {
        launcherIcons = icons || {};
        broadcast('launcher:icons', launcherIcons);
      })
      .catch(() => {
        // 启动器图标提取失败时保留字母占位
      });

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  app.on('before-quit', () => {
    if (discovery) discovery.stop();
    if (server) server.stop().catch(() => {});
  });
}

process.on('uncaughtException', (err) => {
  console.error('未捕获异常:', err);
});
process.on('unhandledRejection', (err) => {
  console.error('未处理的 Promise 拒绝:', err);
});
