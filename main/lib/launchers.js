'use strict';

const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const { psJson } = require('./sys/win');
const {
  cacheFileName,
  toDataUrl,
  extractIcons,
  ensureCacheDir,
  iconCacheDir,
} = require('./iconCache');

function findFile(root, fileName, maxDepth = 5) {
  if (!root || !fs.existsSync(root)) return null;
  const target = fileName.toLowerCase();
  let visited = 0;
  const walk = (dir, depth) => {
    if (depth > maxDepth || visited > 2000) return null;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const entry of entries) {
      visited += 1;
      if (visited > 2000) return null;
      const full = path.join(dir, entry.name);
      if (entry.isFile() && entry.name.toLowerCase() === target) return full;
      if (entry.isDirectory()) {
        const found = walk(full, depth + 1);
        if (found) return found;
      }
    }
    return null;
  };
  return walk(root, 0);
}

async function readLauncherLocations() {
  const script = [
    "$steam = (Get-ItemProperty 'HKCU:\\Software\\Valve\\Steam' -ErrorAction SilentlyContinue).SteamPath",
    "$hyp = (Get-ItemProperty 'HKCU:\\Software\\miHoYo\\HYP\\1_1' -ErrorAction SilentlyContinue).InstallPath",
    "$epic = ''",
    "$roots = @('HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall','HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall')",
    'foreach ($r in $roots) {',
    '  Get-ChildItem $r -ErrorAction SilentlyContinue | ForEach-Object {',
    '    $p = Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue',
    "    if (-not $epic -and $p.DisplayName -eq 'Epic Games Launcher' -and $p.InstallLocation) { $epic = $p.InstallLocation }",
    '  }',
    '}',
    '[pscustomobject]@{ steam = $steam; hyp = $hyp; epic = $epic } | ConvertTo-Json -Compress',
  ].join('\n');
  return (await psJson(script)) || {};
}

async function resolveLauncherExecutables() {
  const locations = await readLauncherLocations();
  const result = {};

  if (locations.steam) {
    const root = String(locations.steam).replace(/\//g, '\\');
    const exe = path.join(root, 'steam.exe');
    if (fs.existsSync(exe)) result.steam = exe;
  }

  if (locations.epic) {
    const base = String(locations.epic);
    const known = path.join(base, 'Launcher', 'Engine', 'Binaries', 'Win64', 'EpicGamesLauncher.exe');
    result.epic = fs.existsSync(known) ? known : findFile(base, 'EpicGamesLauncher.exe');
  }

  if (locations.hyp) {
    const root = String(locations.hyp);
    const known = path.join(root, 'launcher.exe');
    if (fs.existsSync(known)) {
      result.mihoyo = known;
    } else {
      let entries = [];
      try {
        entries = fs.readdirSync(root, { withFileTypes: true });
      } catch {
        entries = [];
      }
      const exe = entries
        .filter((entry) => entry.isFile() && /\.exe$/i.test(entry.name))
        .filter((entry) => !/unins|uninstall|vc_redist|setup/i.test(entry.name))
        .map((entry) => path.join(root, entry.name))[0];
      if (exe) result.mihoyo = exe;
    }
  }

  return result;
}

async function getLauncherIcons() {
  const executables = await resolveLauncherExecutables();
  const cacheDir = ensureCacheDir(iconCacheDir(app.getPath('userData')));
  const icons = {};
  const jobs = [];

  for (const [key, exe] of Object.entries(executables)) {
    if (!exe || !fs.existsSync(exe)) continue;
    const out = path.join(cacheDir, cacheFileName(exe));
    if (fs.existsSync(out)) {
      try {
        icons[key] = toDataUrl(out);
      } catch {
        // 缓存损坏时重新提取
      }
    }
    if (!icons[key]) jobs.push({ key, exe, out });
  }

  if (jobs.length) {
    await extractIcons(jobs);
    for (const job of jobs) {
      if (!fs.existsSync(job.out)) continue;
      try {
        icons[job.key] = toDataUrl(job.out);
      } catch {
        // 单个启动器图标失败不影响其他图标
      }
    }
  }

  return icons;
}

module.exports = { getLauncherIcons, resolveLauncherExecutables };
