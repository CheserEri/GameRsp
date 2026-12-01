'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

async function exists(target) {
  try {
    await fsp.access(target);
    return true;
  } catch {
    return false;
  }
}

async function measureDir(root) {
  let totalBytes = 0;
  let fileCount = 0;
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        try {
          const stat = await fsp.stat(full);
          totalBytes += stat.size;
          fileCount += 1;
        } catch {
          // 忽略刚好被删除或占用导致读取失败的文件
        }
      }
    }
  }
  return { totalBytes, fileCount };
}

// 发送端文件清单：rel 统一使用 / 分隔，便于跨机器按相对路径落地
async function listFiles(root) {
  const pending = [];
  const stack = [{ dir: root, rel: '' }];
  while (stack.length) {
    const current = stack.pop();
    let entries;
    try {
      entries = await fsp.readdir(current.dir, { withFileTypes: true });
    } catch (err) {
      throw new Error(`无法读取目录 ${current.dir}: ${err.message}`);
    }
    for (const entry of entries) {
      const full = path.join(current.dir, entry.name);
      const rel = current.rel ? `${current.rel}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        stack.push({ dir: full, rel });
      } else if (entry.isFile()) {
        pending.push({ abs: full, rel });
      }
    }
  }

  const files = new Array(pending.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(16, pending.length) }, async () => {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= pending.length) return;
      const item = pending[index];
      try {
        const stat = await fsp.stat(item.abs);
        files[index] = {
          rel: item.rel,
          abs: item.abs,
          size: stat.size,
          mtimeMs: stat.mtimeMs,
        };
      } catch {
        files[index] = null;
      }
    }
  });
  await Promise.all(workers);

  return files.filter(Boolean).sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
}

function safeRelative(rel) {
  if (typeof rel !== 'string' || !rel) return null;
  const normalized = rel.replace(/\\/g, '/');
  if (normalized.startsWith('/')) return null;
  if (/^[a-zA-Z]:/.test(normalized)) return null;
  const parts = normalized.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..')) return null;
  return parts.join('/');
}

function resolveInside(root, rel) {
  const abs = path.resolve(root, ...rel.split('/'));
  const base = path.resolve(root);
  if (abs !== base && !abs.startsWith(base + path.sep)) return null;
  return abs;
}

function sanitizeFolderName(name) {
  const cleaned = String(name || '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');
  return (cleaned || 'Game').slice(0, 80);
}

module.exports = {
  exists,
  measureDir,
  listFiles,
  safeRelative,
  resolveInside,
  sanitizeFolderName,
};
