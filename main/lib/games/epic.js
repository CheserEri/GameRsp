'use strict';

const fsp = require('fs').promises;
const path = require('path');
const { exists } = require('../sys/fsutil');

const INSTALLED_DAT = 'C:\\ProgramData\\Epic\\UnrealEngineLauncher\\LauncherInstalled.dat';
const MANIFEST_DIR = 'C:\\ProgramData\\Epic\\EpicGamesLauncher\\Data\\Manifests';

function hasGameCategory(categories) {
  if (!categories) return false;
  const list = Array.isArray(categories) ? categories : String(categories).split(',');
  return list.some((item) => String(item).trim().toLowerCase() === 'games');
}

async function readItems() {
  let names = [];
  try {
    names = await fsp.readdir(MANIFEST_DIR);
  } catch {
    return [];
  }
  const items = [];
  for (const name of names.filter((n) => n.toLowerCase().endsWith('.item'))) {
    try {
      const text = await fsp.readFile(path.join(MANIFEST_DIR, name), 'utf8');
      const data = JSON.parse(text);
      items.push({ ...data, __itemFile: name });
    } catch {
      // 单个清单解析失败时跳过
    }
  }
  return items;
}

async function readInstalledList() {
  try {
    const text = await fsp.readFile(INSTALLED_DAT, 'utf8');
    const data = JSON.parse(text);
    return Array.isArray(data.InstallationList) ? data.InstallationList : [];
  } catch {
    return [];
  }
}

async function scan() {
  const [items, installed] = await Promise.all([readItems(), readInstalledList()]);
  const installedByApp = new Map(
    installed.map((entry) => [String(entry.AppName || '').toLowerCase(), entry])
  );

  const games = new Map();
  for (const item of items) {
    if (!item.InstallLocation) continue;
    // 只保留真正的游戏，过滤 Unreal Engine / Fab / Quixel 等引擎与插件
    if (!hasGameCategory(item.AppCategories)) continue;
    if (!(await exists(item.InstallLocation))) continue;
    const key = path.resolve(item.InstallLocation).toLowerCase();
    if (games.has(key)) continue;
    const appName = String(item.AppName || item.__itemFile.replace(/\.item$/i, ''));
    const installedEntry = installedByApp.get(appName.toLowerCase());
    games.set(key, {
      id: `epic:${appName}`,
      launcher: 'epic',
      launcherName: 'Epic Games',
      name: item.DisplayName || appName,
      path: path.resolve(item.InstallLocation),
      sizeBytes: Number(item.InstallSize || 0),
      exists: true,
      source: 'auto',
      appId: appName,
      meta: {
        catalogNamespace: item.CatalogNamespace || '',
        catalogItemId: item.CatalogItemId || '',
        completeVersion: item.CompleteVersion || '',
        appVersion: installedEntry ? installedEntry.AppVersion : item.AppVersionString || '',
        launchExecutable: item.LaunchExecutable || '',
        stagingLocation: item.StagingLocation || '',
        manifestPath: item.CompleteManifestPath || '',
        itemFile: item.__itemFile,
        installationGuid: item.InstallationGuid || '',
      },
    });
  }

  // 极端情况下 Manifests 目录不可读，退化用 LauncherInstalled.dat 的路径
  if (games.size === 0) {
    for (const entry of installed) {
      if (!entry.InstallLocation) continue;
      if (!(await exists(entry.InstallLocation))) continue;
      const key = path.resolve(entry.InstallLocation).toLowerCase();
      if (games.has(key)) continue;
      games.set(key, {
        id: `epic:${entry.AppName || key}`,
        launcher: 'epic',
        launcherName: 'Epic Games',
        name: entry.AppName || path.basename(entry.InstallLocation),
        path: path.resolve(entry.InstallLocation),
        sizeBytes: 0,
        exists: true,
        source: 'auto',
        appId: String(entry.AppName || ''),
        meta: { appVersion: entry.AppVersion || '', degraded: true },
      });
    }
  }

  return [...games.values()];
}

module.exports = { scan, readItems, readInstalledList };
