'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { psText, quotePs } = require('./sys/win');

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

function toDataUrl(file) {
  const buffer = fs.readFileSync(file);
  return `data:image/png;base64,${buffer.toString('base64')}`;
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

async function extractIcons(jobs) {
  if (!jobs.length) return;
  await psText(buildScript(jobs));
}

function ensureCacheDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

module.exports = {
  cacheFileName,
  toDataUrl,
  buildScript,
  extractIcons,
  ensureCacheDir,
  iconCacheDir: (userData) => path.join(userData, 'icon-cache'),
};
