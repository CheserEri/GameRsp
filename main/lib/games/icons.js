'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app } = require('electron');
const { psText, quotePs } = require('../sys/win');

// 这些名字通常是安装器、修复工具或辅助进程，不是游戏主程序
const HELPER_PATTERN =
  /(unins|uninstall|setup|install|redist|vcredist|dxsetup|dxwebsetup|crash|report|updat|launcher|createdump|easyanticheat|battleye|dotnet)/i;

function normalize(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '');
}

function tokensOf(value) {
  return String(value || '')
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fa5]+/)
    .filter((token) => token.length >= 3);
}

function listExeFiles(dir, maxDepth) {
  const result = [];
  const walk = (current, depth) => {
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isFile() && /\.exe$/i.test(entry.name)) {
        try {
          const stat = fs.statSync(full);
          result.push({
            path: full,
            stem: entry.name.replace(/\.exe$/i, ''),
            size: stat.size,
          });
        } catch {
          // 忽略刚好无法读取的文件
        }
      } else if (entry.isDirectory() && depth < maxDepth) {
        walk(full, depth + 1);
      }
    }
  };
  walk(dir, 0);
  return result;
}

function scoreCandidate(game, candidate) {
  const gameName = normalize(game.name);
  const stem = normalize(candidate.stem);
  let score = 0;

  if (gameName && stem === gameName) score += 100;
  else if (gameName && stem && (stem.includes(gameName) || gameName.includes(stem))) score += 60;

  for (const token of tokensOf(game.name)) {
    if (token.length >= 3 && stem.includes(token)) score += 22;
  }

  if (/64$/i.test(candidate.stem)) score += 8;
  score += Math.min(18, Math.log10(candidate.size + 10) * 3);

  if (HELPER_PATTERN.test(candidate.stem)) score -= 120;
  if (candidate.stem.length < 3) score -= 40;

  return score;
}

function resolveExecutable(game) {
  // Epic 的 .item 里有官方启动入口，优先使用
  const launchExecutable = game.meta && game.meta.launchExecutable;
  if (game.launcher === 'epic' && launchExecutable) {
    const candidate = path.resolve(game.path, launchExecutable);
    if (fs.existsSync(candidate) && /\.exe$/i.test(candidate)) return candidate;
  }

  let candidates = listExeFiles(game.path, 0);
  if (!candidates.length) candidates = listExeFiles(game.path, 2);
  if (!candidates.length) return null;

  candidates.sort((a, b) => scoreCandidate(game, b) - scoreCandidate(game, a));
  return candidates[0].path;
}

function cacheFileName(exePath) {
  let stat = null;
  try {
    stat = fs.statSync(exePath);
  } catch {
    stat = null;
  }
  const raw = `${exePath.toLowerCase()}|${stat ? stat.mtimeMs : 0}|${stat ? stat.size : 0}`;
  return `${crypto.createHash('md5').update(raw).digest('hex')}.png`;
}

function buildScript(jobs) {
  const pairs = jobs
    .map((job) => `  @{ src = ${quotePs(job.exe)}; out = ${quotePs(job.out)} }`)
    .join('\n');

  return [
    'Add-Type -AssemblyName System.Drawing',
    "Add-Type -TypeDefinition @'",
    'using System;',
    'using System.Drawing;',
    'using System.Runtime.InteropServices;',
    'public static class GameRspIcon {',
    '  [DllImport("user32.dll", CharSet = CharSet.Unicode)]',
    '  private static extern uint PrivateExtractIcons(string file, int index, int cx, int cy, IntPtr[] icons, uint[] ids, uint count, uint flags);',
    '  [DllImport("user32.dll")]',
    '  private static extern bool DestroyIcon(IntPtr handle);',
    '  public static void Save(string file, string output, int size) {',
    '    int[] sizes = new int[] { size, 128, 64, 48, 32 };',
    '    foreach (int requested in sizes) {',
    '      IntPtr[] icons = new IntPtr[1];',
    '      uint[] ids = new uint[1];',
    '      uint count = PrivateExtractIcons(file, 0, requested, requested, icons, ids, 1, 0);',
    '      if (count == 0 || icons[0] == IntPtr.Zero) continue;',
    '      try {',
    '        using (Icon icon = Icon.FromHandle(icons[0])) {',
    '          using (Bitmap bitmap = icon.ToBitmap()) {',
    '            bitmap.Save(output, System.Drawing.Imaging.ImageFormat.Png);',
    '          }',
    '        }',
    '        return;',
    '      } finally {',
    '        DestroyIcon(icons[0]);',
    '      }',
    '    }',
    '    throw new Exception("no icon resource");',
    '  }',
    '}',
    "'@ -ReferencedAssemblies System.Drawing",
    '$targets = @(',
    pairs,
    ')',
    'foreach ($t in $targets) {',
    '  try {',
    '    [GameRspIcon]::Save($t.src, $t.out, 256)',
    "    Write-Output ('OK|' + $t.out)",
    '  } catch {',
    "    Write-Output ('FAIL|' + $t.out + '|' + $_.Exception.Message)",
    '  }',
    '}',
  ].join('\n');
}

function toDataUrl(file) {
  const buffer = fs.readFileSync(file);
  return `data:image/png;base64,${buffer.toString('base64')}`;
}

async function attachIcons(games) {
  const cacheDir = path.join(app.getPath('userData'), 'icon-cache');
  fs.mkdirSync(cacheDir, { recursive: true });

  const jobs = [];
  for (const game of games) {
    try {
      const exe = resolveExecutable(game);
      if (!exe) continue;
      const out = path.join(cacheDir, cacheFileName(exe));
      if (fs.existsSync(out)) {
        game.icon = toDataUrl(out);
        game.meta = { ...(game.meta || {}), iconSource: exe };
      } else {
        jobs.push({ game, exe, out });
      }
    } catch {
      // 单款游戏图标失败不影响整体列表
    }
  }

  if (!jobs.length) return games;

  await psText(buildScript(jobs));

  for (const job of jobs) {
    if (!fs.existsSync(job.out)) continue;
    try {
      job.game.icon = toDataUrl(job.out);
      job.game.meta = { ...(job.game.meta || {}), iconSource: job.exe };
    } catch {
      // 读取失败时保留字母占位图标
    }
  }
  return games;
}

module.exports = { attachIcons };
