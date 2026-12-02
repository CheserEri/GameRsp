'use strict';

// 浏览器直接打开 renderer 或显式 --mock 时使用的假数据，Electron 正常模式不会启用
(function () {
  const forced = new URLSearchParams(location.search).get('mock') === '1';
  if (window.gamersp && !forced) return;

  const GB = 1024 * 1024 * 1024;
  let settings = {
    deviceId: 'mock-device',
    deviceName: 'Nayuta',
    peerIp: '192.168.31.103',
    peerPort: 24800,
    port: 24800,
    activePort: 24800,
    receiveEnabled: true,
    receiveDir: 'D:\\GameRsp',
    customGames: [],
  };

  const games = [
    {
      id: 'steam:431960',
      launcher: 'steam',
      launcherName: 'Steam',
      name: 'Wallpaper Engine',
      path: 'D:\\SteamLibrary\\steamapps\\common\\wallpaper_engine',
      sizeBytes: 826555680,
      exists: true,
      appId: '431960',
      meta: { version: '' },
    },
    {
      id: 'epic:fa4240e57a3c46b39f169041b7811293',
      launcher: 'epic',
      launcherName: 'Epic Games',
      name: '霍格沃茨之遗',
      path: 'E:\\Games\\EpicLibrary\\HogwartsLegacy',
      sizeBytes: 76700981001,
      exists: true,
      appId: 'fa4240e57a3c46b39f169041b7811293',
      meta: { version: '2153883' },
    },
    {
      id: 'mihoyo:hk4e_cn',
      launcher: 'mihoyo',
      launcherName: '米哈游',
      name: '原神',
      path: 'D:\\MiHoYo\\miHoYo Launcher\\games\\Genshin Impact Game',
      sizeBytes: 88 * GB,
      exists: true,
      appId: 'hk4e_cn',
      meta: { version: '7.2.0' },
    },
  ];

  const history = [
    {
      id: 'h2',
      direction: 'send',
      name: '霍格沃茨之遗',
      launcher: 'epic',
      path: 'E:\\Games\\EpicLibrary\\HogwartsLegacy',
      appId: 'fa4240e57a3c46b39f169041b7811293',
      bytesDone: 61 * GB,
      totalBytes: 76.7 * GB,
      fileCount: 536,
      status: 'failed',
      peer: '192.168.31.103',
      destPath: '',
      error: 'read ECONNRESET',
      startedAt: Date.now() - 7200000,
      finishedAt: Date.now() - 3600000,
    },
    {
      id: 'h1',
      direction: 'send',
      name: '崩坏：星穹铁道',
      launcher: 'mihoyo',
      path: 'D:\\MiHoYo\\miHoYo Launcher\\games\\Star Rail',
      bytesDone: 42 * GB,
      totalBytes: 42 * GB,
      fileCount: 0,
      status: 'done',
      peer: '192.168.31.103',
      destPath: '',
      error: '',
      startedAt: Date.now() - 86400000,
      finishedAt: Date.now() - 86000000,
    },
  ];

  const updateListeners = new Set();
  const finishListeners = new Set();
  const active = [
    {
      id: 'mock_active_1',
      direction: 'send',
      name: '霍格沃茨之遗',
      launcher: 'epic',
      path: 'E:\\Games\\EpicLibrary\\HogwartsLegacy',
      appId: 'fa4240e57a3c46b39f169041b7811293',
      bytesDone: 28.4 * GB,
      totalBytes: 76.7 * GB,
      filesDone: 812,
      fileCount: 2046,
      status: 'active',
      speed: 42 * 1024 * 1024,
      startedAt: Date.now() - 600000,
      finishedAt: 0,
      peer: '192.168.31.103',
      destPath: '',
      error: '',
    },
  ];
  const timers = new Map();

  function emit(dto) {
    updateListeners.forEach((cb) => cb(dto));
  }

  function finish(dto) {
    const index = active.findIndex((item) => item.id === dto.id);
    if (index >= 0) active.splice(index, 1);
    history.unshift(dto);
    finishListeners.forEach((cb) => cb(dto));
  }

  function simulate(record) {
    record.status = 'active';
    emit({ ...record });
    const started = Date.now();
    const timer = setInterval(() => {
      const elapsed = (Date.now() - started) / 1000;
      const done = Math.min(record.totalBytes, Math.round(elapsed * 34 * 1024 * 1024));
      record.bytesDone = done;
      record.filesDone = Math.min(record.fileCount, Math.round((done / record.totalBytes) * record.fileCount));
      record.speed = 34 * 1024 * 1024;
      emit({ ...record });
      if (done >= record.totalBytes) {
        clearInterval(timer);
        timers.delete(record.id);
        record.status = 'done';
        record.speed = 0;
        record.finishedAt = Date.now();
        finish({ ...record });
      }
    }, 320);
    timers.set(record.id, timer);
  }

  window.__mock = {
    getInfo: async () => ({
      deviceName: settings.deviceName,
      hostname: settings.deviceName,
      localIps: ['192.168.31.85'],
      port: 24800,
      peerIp: settings.peerIp,
      receiveEnabled: settings.receiveEnabled,
      receiveDir: settings.receiveDir,
      platform: 'win32',
      appVersion: '0.1.0',
      serverError: '',
      userData: '',
      launcherIcons: {},
    }),
    getSettings: async () => ({ ...settings }),
    saveSettings: async (patch) => {
      settings = { ...settings, ...patch, activePort: 24800 };
      return { ok: true, settings: { ...settings } };
    },
    scanGames: async () => ({ ok: true, games, errors: [] }),
    addCustomGame: async () => ({ ok: false, error: '浏览器预览不支持添加目录' }),
    removeCustomGame: async () => ({ ok: false, error: '浏览器预览不支持移除目录' }),
    pickFolder: async () => ({ ok: false, canceled: true }),
    getDiscovered: async () => [
      {
        id: 'mock-peer',
        name: 'WORKSTATION',
        ip: '192.168.31.103',
        port: 24800,
        receiveEnabled: true,
        lastSeen: Date.now(),
      },
    ],
    onDiscovery: () => () => {},
    getLauncherIcons: async () => ({}),
    onLauncherIcons: () => () => {},
    pingPeer: async () => ({
      ok: true,
      peer: { app: 'GameRsp', deviceName: 'WORKSTATION', port: 24800, receiveEnabled: true },
    }),
    sendGame: async ({ game }) => {
      const record = {
        id: `s_${Date.now()}`,
        direction: 'send',
        name: game.name,
        launcher: game.launcher,
        path: game.path,
        appId: game.appId || '',
        bytesDone: 0,
        totalBytes: game.sizeBytes || 1,
        filesDone: 0,
        fileCount: 120,
        status: 'preparing',
        speed: 0,
        startedAt: Date.now(),
        finishedAt: 0,
        peer: settings.peerIp,
        destPath: '',
        error: '',
      };
      active.unshift(record);
      emit({ ...record });
      setTimeout(() => simulate(record), 300);
      return { ok: true, clientId: record.id };
    },
    resumeTransfer: async (id) => {
      const entry = history.find((item) => item.id === id);
      if (!entry || !entry.path) return { ok: false, error: '该记录缺少源目录，无法续传' };
      const record = {
        id: `s_${Date.now()}`,
        direction: 'send',
        name: entry.name,
        launcher: entry.launcher,
        path: entry.path,
        appId: entry.appId || '',
        bytesDone: entry.bytesDone || 0,
        totalBytes: entry.totalBytes || 1,
        filesDone: 0,
        fileCount: 120,
        status: 'preparing',
        speed: 0,
        startedAt: Date.now(),
        finishedAt: 0,
        peer: settings.peerIp,
        destPath: '',
        error: '',
      };
      active.unshift(record);
      emit({ ...record });
      setTimeout(() => simulate(record), 300);
      return { ok: true, clientId: record.id };
    },
    cancelTransfer: async (id) => {
      const record = active.find((item) => item.id === id);
      if (record) {
        const timer = timers.get(id);
        if (timer) clearInterval(timer);
        timers.delete(id);
        record.status = 'cancelled';
        record.finishedAt = Date.now();
        record.speed = 0;
        finish({ ...record });
      }
      return { ok: true };
    },
    listTransfers: async () => ({
      active: active.map((item) => ({ ...item })),
      history: history.map((item) => ({ ...item })),
    }),
    clearHistory: async () => {
      history.length = 0;
      return { ok: true };
    },
    openPath: async () => ({ ok: true }),
    onTransfer: (cb) => {
      updateListeners.add(cb);
      return () => updateListeners.delete(cb);
    },
    onTransferFinished: (cb) => {
      finishListeners.add(cb);
      return () => finishListeners.delete(cb);
    },
    onMaximized: () => () => {},
    window: { minimize() {}, toggleMax() {}, close() {} },
  };
})();
