'use strict';

const path = require('path');
const steam = require('./steam');
const epic = require('./epic');
const mihoyo = require('./mihoyo');
const { exists } = require('../sys/fsutil');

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
      // 启动器没有登记任何游戏时，直接用启动器自带的 games 目录
      const roots = await mihoyo.readLauncherGameRoots();
      if (roots.length) return roots[0];
      return null;
    }
  } catch {
    // 启动器目录读取失败按未检测到处理
  }
  return null;
}

module.exports = { findReceiveRoot };
