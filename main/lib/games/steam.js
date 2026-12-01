'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { psText } = require('../sys/win');
const { parseVdf } = require('../sys/vdf');
const { exists } = require('../sys/fsutil');

const COMMON_ROOTS = [
  'C:\\Program Files (x86)\\Steam',
  'C:\\Program Files\\Steam',
  'D:\\Steam',
  'E:\\Steam',
  'D:\\SteamLibrary',
  'E:\\SteamLibrary',
];

async function findSteamRoot() {
  const fromRegistry = await psText(
    "Get-ItemProperty -Path 'HKCU:\\Software\\Valve\\Steam' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty SteamPath"
  );
  const candidates = [];
  if (fromRegistry) candidates.push(fromRegistry.replace(/\//g, '\\'));
  candidates.push(...COMMON_ROOTS);
  for (const candidate of candidates) {
    if (await exists(path.join(candidate, 'steamapps'))) return candidate;
  }
  return null;
}

async function readLibraryPaths(steamRoot) {
  const libraries = new Set([path.resolve(steamRoot)]);
  const vdfFiles = [
    path.join(steamRoot, 'steamapps', 'libraryfolders.vdf'),
    path.join(steamRoot, 'config', 'libraryfolders.vdf'),
  ];
  for (const file of vdfFiles) {
    try {
      const text = await fsp.readFile(file, 'utf8');
      const parsed = parseVdf(text);
      // 新版是 "libraryfolders" + 子对象，旧版是 "LibraryFolders" + 数字到路径的直接键值
      const folders = parsed.libraryfolders || parsed.LibraryFolders || {};
      for (const value of Object.values(folders)) {
        if (value && typeof value === 'object' && typeof value.path === 'string') {
          libraries.add(path.resolve(value.path));
        } else if (typeof value === 'string' && /^[a-zA-Z]:[\\/]/.test(value)) {
          libraries.add(path.resolve(value));
        }
      }
    } catch {
      // 文件不存在或不可读时跳过
    }
  }
  return [...libraries];
}

async function scan() {
  const steamRoot = await findSteamRoot();
  if (!steamRoot) return [];

  const libraries = await readLibraryPaths(steamRoot);
  const games = new Map();

  for (const library of libraries) {
    const steamapps = path.join(library, 'steamapps');
    let entries = [];
    try {
      entries = await fsp.readdir(steamapps);
    } catch {
      continue;
    }
    const manifests = entries.filter((name) => /^appmanifest_\d+\.acf$/i.test(name));
    for (const manifestName of manifests) {
      const manifestPath = path.join(steamapps, manifestName);
      try {
        const text = await fsp.readFile(manifestPath, 'utf8');
        const appState = parseVdf(text).AppState;
        if (!appState) continue;
        const appId = String(appState.appid || manifestName.match(/\d+/)[0]);
        // Steamworks 公共运行库不是游戏，避免出现在迁移列表里
        if (appId === '228980') continue;
        const stateFlags = Number(appState.StateFlags || 0);
        if ((stateFlags & 4) !== 4) continue;
        const installDir = appState.installdir;
        if (!installDir) continue;
        const gamePath = path.join(steamapps, 'common', installDir);
        if (!(await exists(gamePath))) continue;
        if (games.has(appId)) continue;
        games.set(appId, {
          id: `steam:${appId}`,
          launcher: 'steam',
          launcherName: 'Steam',
          name: appState.name || installDir,
          path: gamePath,
          sizeBytes: Number(appState.SizeOnDisk || 0),
          exists: true,
          source: 'auto',
          appId,
          meta: {
            buildId: appState.buildid || '',
            stateFlags,
            lastUpdated: Number(appState.LastUpdated || 0),
            libraryPath: library,
            manifestPath,
            installDir,
          },
        });
      } catch {
        // 单个清单损坏不影响整体扫描
      }
    }
  }

  return [...games.values()];
}

module.exports = { scan, findSteamRoot, readLibraryPaths };
