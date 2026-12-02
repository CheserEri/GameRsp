'use strict';

const fsp = require('fs').promises;
const path = require('path');
const { psJson } = require('../sys/win');
const { exists, measureDir } = require('../sys/fsutil');

const GAME_NAMES = {
  hk4e_cn: '原神',
  hk4e_global: '原神（国际服）',
  hkrpg_cn: '崩坏：星穹铁道',
  hkrpg_global: '崩坏：星穹铁道（国际服）',
  nap_cn: '绝区零',
  nap_global: '绝区零（国际服）',
  bh3_cn: '崩坏3',
  bh3_global: '崩坏3（国际服）',
};

// 启动器目录被直接拷贝时，config.ini 缺失业务代号，用主程序名兜底识别
const EXE_GAMES = {
  'yuanshen.exe': 'hk4e_cn',
  'genshinimpact.exe': 'hk4e_global',
  'starrail.exe': 'hkrpg_cn',
  'zenlesszonezero.exe': 'nap_cn',
  'bh3.exe': 'bh3_cn',
};

// 从卸载注册表找到米哈游启动器的安装目录（仅存在的）
async function readLauncherInstallLocations() {
  const script = [
    '$roots=@()',
    "$keys=@('HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*')",
    "Get-ItemProperty $keys -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -match 'miHoYo|米哈游|HoYoPlay|HoYo Play' -and $_.InstallLocation } | ForEach-Object { $roots += $_.InstallLocation }",
    'ConvertTo-Json -InputObject $roots -Compress',
  ].join('\n');
  const data = await psJson(script);
  const locations = Array.isArray(data) ? data : data ? [data] : [];
  const dirs = [];
  for (const location of locations) {
    const dir = String(location || '').trim();
    if (!dir) continue;
    const key = path.resolve(dir).toLowerCase();
    if (dirs.some((item) => path.resolve(item).toLowerCase() === key)) continue;
    if (await exists(dir)) dirs.push(dir);
  }
  return dirs;
}

// 启动器自带 games 目录（仅存在的），游戏目录被直接拷贝时用它来识别
async function readLauncherGameRoots() {
  const candidates = [];
  const push = (dir) => {
    if (!dir) return;
    const key = path.resolve(dir).toLowerCase();
    if (!candidates.some((item) => path.resolve(item).toLowerCase() === key)) candidates.push(dir);
  };
  for (const location of await readLauncherInstallLocations()) push(path.join(location, 'games'));
  for (const base of [
    process.env['ProgramFiles'],
    process.env['ProgramFiles(x86)'],
    process.env['LOCALAPPDATA'],
  ]) {
    if (base) push(path.join(base, 'miHoYo Launcher', 'games'));
  }
  const roots = [];
  for (const dir of candidates) {
    if (await exists(dir)) roots.push(dir);
  }
  return roots;
}

// 启动器主程序，用于接收完成后引导用户“定位游戏”
async function findLauncherExe() {
  for (const location of await readLauncherInstallLocations()) {
    for (const name of ['launcher.exe', 'HYP.exe']) {
      const exe = path.join(location, name);
      if (await exists(exe)) return exe;
    }
  }
  return '';
}

// 识别一个疑似游戏目录：优先读 config.ini 里的业务代号，其次按主程序名判断
async function identifyGame(dir) {
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  const files = new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name.toLowerCase()));
  if (!files.has('config.ini')) return null;
  let biz = '';
  let version = '';
  let channel = '';
  try {
    const text = await fsp.readFile(path.join(dir, 'config.ini'), 'utf8');
    const hit = text.match(
      /"(hk4e_cn|hk4e_global|hkrpg_cn|hkrpg_global|nap_cn|nap_global|bh3_cn|bh3_global)"/
    );
    if (hit) biz = hit[1];
    const ver = text.match(/^\s*game_version\s*=\s*(.+)$/m);
    version = ver ? ver[1].trim() : '';
    const ch = text.match(/^\s*channel\s*=\s*(.+)$/m);
    channel = ch ? ch[1].trim() : '';
  } catch {
    // config.ini 读不到时用主程序名兜底
  }
  if (!biz) {
    for (const [name, id] of Object.entries(EXE_GAMES)) {
      if (files.has(name)) {
        biz = id;
        break;
      }
    }
  }
  if (!biz) return null;
  if (![...files].some((name) => name.endsWith('.exe'))) return null;
  return { biz, version, channel };
}

async function readHypEntries() {
  const script = [
    "$root='HKCU:\\Software\\miHoYo\\HYP\\1_1'",
    '$list=@()',
    'if (Test-Path $root) {',
    '  Get-ChildItem $root | ForEach-Object {',
    '    $v = Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue',
    '    $list += [pscustomobject]@{ biz = $_.PSChildName; installPath = $v.GameInstallPath; gameBiz = $v.GameBiz }',
    '  }',
    '}',
    'ConvertTo-Json -InputObject $list -Compress -Depth 4',
  ].join('\n');
  const data = await psJson(script);
  if (!data) return [];
  return Array.isArray(data) ? data : [data];
}

async function readConfigVersion(gamePath) {
  try {
    const text = await fsp.readFile(path.join(gamePath, 'config.ini'), 'utf8');
    const version = text.match(/^\s*game_version\s*=\s*(.+)$/m);
    const channel = text.match(/^\s*channel\s*=\s*(.+)$/m);
    return {
      version: version ? version[1].trim() : '',
      channel: channel ? channel[1].trim() : '',
    };
  } catch {
    return { version: '', channel: '' };
  }
}

async function scan() {
  const entries = await readHypEntries();
  const results = [];
  const knownPaths = new Set();
  const knownBizzes = new Set();
  const roots = new Set();

  for (const entry of entries) {
    const installPath = (entry.installPath || '').trim();
    if (!installPath) continue;
    if (!(await exists(installPath))) continue;
    const biz = entry.gameBiz || entry.biz;
    const config = await readConfigVersion(installPath);
    const size = await measureDir(installPath);
    knownPaths.add(path.resolve(installPath).toLowerCase());
    knownBizzes.add(biz);
    roots.add(path.dirname(path.resolve(installPath)));
    results.push({
      id: `mihoyo:${biz}`,
      launcher: 'mihoyo',
      launcherName: '米哈游',
      name: GAME_NAMES[biz] || biz || path.basename(installPath),
      path: path.resolve(installPath),
      sizeBytes: size.totalBytes,
      fileCount: size.fileCount,
      exists: true,
      source: 'auto',
      appId: biz,
      meta: {
        biz,
        version: config.version,
        channel: config.channel,
        registryKey: `HKCU\\Software\\miHoYo\\HYP\\1_1\\${biz}`,
      },
    });
  }

  // 游戏目录是拷贝进来的（启动器未登记）时，回退扫描启动器的 games 目录
  for (const root of await readLauncherGameRoots()) roots.add(path.resolve(root));
  for (const root of roots) {
    let dirs = [];
    try {
      dirs = await fsp.readdir(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const dir of dirs) {
      if (!dir.isDirectory()) continue;
      const abs = path.join(root, dir.name);
      if (knownPaths.has(path.resolve(abs).toLowerCase())) continue;
      const info = await identifyGame(abs);
      if (!info || knownBizzes.has(info.biz)) continue;
      const size = await measureDir(abs);
      knownPaths.add(path.resolve(abs).toLowerCase());
      knownBizzes.add(info.biz);
      results.push({
        id: `mihoyo:${info.biz}`,
        launcher: 'mihoyo',
        launcherName: '米哈游',
        name: GAME_NAMES[info.biz] || dir.name,
        path: path.resolve(abs),
        sizeBytes: size.totalBytes,
        fileCount: size.fileCount,
        exists: true,
        source: 'auto',
        appId: info.biz,
        meta: {
          biz: info.biz,
          version: info.version,
          channel: info.channel,
          registryKey: '',
        },
      });
    }
  }
  return results;
}

module.exports = { scan, readHypEntries, readLauncherGameRoots, findLauncherExe };
