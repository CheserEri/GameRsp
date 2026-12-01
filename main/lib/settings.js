'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { app } = require('electron');

const FILE_NAME = 'settings.json';

function defaultReceiveDir() {
  try {
    return path.join(app.getPath('downloads'), 'GameRsp');
  } catch {
    return path.join(os.homedir(), 'Downloads', 'GameRsp');
  }
}

function defaults() {
  return {
    deviceId: crypto.randomUUID(),
    deviceName: os.hostname() || '本机',
    peerIp: '',
    peerPort: 24800,
    port: 24800,
    activePort: 24800,
    receiveEnabled: true,
    receiveDir: defaultReceiveDir(),
    customGames: [],
  };
}

class Settings {
  constructor() {
    this.file = path.join(app.getPath('userData'), FILE_NAME);
    this.data = this.load();
    if (!this.data.deviceId) {
      this.data.deviceId = crypto.randomUUID();
      this.save();
    }
  }

  load() {
    try {
      const raw = fs.readFileSync(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      return { ...defaults(), ...parsed };
    } catch {
      return defaults();
    }
  }

  get() {
    return this.data;
  }

  set(patch = {}) {
    this.data = { ...this.data, ...patch };
    this.save();
    return this.data;
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
      fs.renameSync(tmp, this.file);
    } catch {
      // 配置写入失败不应导致主进程崩溃
    }
  }
}

module.exports = { Settings, defaultReceiveDir };
