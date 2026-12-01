'use strict';

const path = require('path');
const steam = require('./steam');
const epic = require('./epic');
const mihoyo = require('./mihoyo');
const { attachIcons } = require('./icons');
const { exists, measureDir } = require('../sys/fsutil');

const LAUNCHER_RANK = { steam: 0, epic: 1, mihoyo: 2, custom: 3 };

async function scanCustom(customGames, errors) {
  const games = [];
  for (const entry of customGames) {
    if (!entry || !entry.path) continue;
    const existsOnDisk = await exists(entry.path);
    let sizeBytes = 0;
    let fileCount = 0;
    if (existsOnDisk) {
      try {
        const measured = await measureDir(entry.path);
        sizeBytes = measured.totalBytes;
        fileCount = measured.fileCount;
      } catch (err) {
        errors.push(`自定义路径 ${entry.path}: ${err.message}`);
      }
    }
    games.push({
      id: entry.id || `custom:${path.resolve(entry.path)}`,
      launcher: 'custom',
      launcherName: '自定义',
      name: entry.name || path.basename(entry.path),
      path: path.resolve(entry.path),
      sizeBytes,
      fileCount,
      exists: existsOnDisk,
      source: 'custom',
      appId: '',
      meta: { addedAt: entry.addedAt || 0 },
    });
  }
  return games;
}

async function scanAll(settings) {
  const errors = [];
  const tasks = [
    ['Steam', steam.scan],
    ['Epic Games', epic.scan],
    ['米哈游', mihoyo.scan],
  ];
  const settled = await Promise.all(
    tasks.map(async ([label, fn]) => {
      try {
        return await fn();
      } catch (err) {
        errors.push(`${label} 扫描失败: ${err.message}`);
        return [];
      }
    })
  );
  const custom = await scanCustom(settings.customGames || [], errors);
  const games = [...settled.flat(), ...custom];
  games.sort((a, b) => {
    const rank = (LAUNCHER_RANK[a.launcher] ?? 9) - (LAUNCHER_RANK[b.launcher] ?? 9);
    if (rank !== 0) return rank;
    return String(a.name).localeCompare(String(b.name), 'zh-Hans-CN');
  });
  try {
    await attachIcons(games);
  } catch {
    // 图标提取失败时保留启动器色块占位
  }
  return { games, errors };
}

// 接收端落地目录：优先放进本机对应启动器自己的游戏目录，检测不到时返回 null 由调用方回落
async function findReceiveRoot(launcher) {
  try {
    if (launcher === 'steam') {
      const root = await steam.findSteamRoot();
      if (!root) return null;
      const libraries = await steam.readLibraryPaths(root);
      for (const library of libraries) {
        if (await exists(path.join(library, 'steamapps'))) {
          return path.join(library, 'steamapps', 'common');
        }
      }
      return null;
    }

    if (launcher === 'epic') {
      const locations = [
        ...(await epic.readItems()).map((item) => item.InstallLocation),
        ...(await epic.readInstalledList()).map((item) => item.InstallLocation),
      ];
      for (const location of locations) {
        const dir = String(location || '').trim();
        if (dir && (await exists(dir))) return path.dirname(dir);
      }
      return null;
    }

    if (launcher === 'mihoyo') {
      const entries = await mihoyo.readHypEntries();
      for (const entry of entries) {
        const dir = String(entry.installPath || '').trim();
        if (dir && (await exists(dir))) return path.dirname(dir);
      }
      return null;
    }
  } catch {
    // 启动器目录读取失败按未检测到处理
  }
  return null;
}

module.exports = { scanAll, findReceiveRoot };
