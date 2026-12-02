'use strict';

const fs = require('fs');
const path = require('path');

const MAX_ITEMS = 60;

class History {
  constructor(userDataDir) {
    this.file = path.join(userDataDir, 'history.json');
    this.items = this.load();
  }

  load() {
    try {
      const raw = fs.readFileSync(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.items, null, 2), 'utf8');
    } catch {
      // 历史记录写入失败不影响传输
    }
  }

  add(dto) {
    if (!dto || !dto.id) return;
    const entry = {
      id: dto.id,
      direction: dto.direction,
      name: dto.name,
      launcher: dto.launcher,
      bytesDone: dto.bytesDone,
      totalBytes: dto.totalBytes,
      fileCount: dto.fileCount,
      status: dto.status,
      peer: dto.peer,
      destPath: dto.destPath || '',
      path: dto.path || '',
      appId: dto.appId || '',
      error: dto.error || '',
      startedAt: dto.startedAt || 0,
      finishedAt: dto.finishedAt || Date.now(),
    };
    const existing = this.items.findIndex((item) => item.id === entry.id);
    if (existing >= 0) this.items.splice(existing, 1);
    this.items.unshift(entry);
    if (this.items.length > MAX_ITEMS) this.items.length = MAX_ITEMS;
    this.save();
  }

  get(id) {
    return this.items.find((item) => item.id === id) || null;
  }

  list() {
    return this.items.slice(0, MAX_ITEMS);
  }

  clear() {
    this.items = [];
    this.save();
  }
}

module.exports = { History };
