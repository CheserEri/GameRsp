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
  for (const entry of entries) {
    const installPath = (entry.installPath || '').trim();
    if (!installPath) continue;
    if (!(await exists(installPath))) continue;
    const biz = entry.gameBiz || entry.biz;
    const config = await readConfigVersion(installPath);
    const size = await measureDir(installPath);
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
  return results;
}

module.exports = { scan, readHypEntries };
