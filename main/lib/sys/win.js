'use strict';

const { execFile } = require('child_process');

function execFileP(file, args, options = {}) {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { windowsHide: true, maxBuffer: 32 * 1024 * 1024, ...options },
      (err, stdout, stderr) => {
        resolve({ ok: !err, stdout: stdout || '', stderr: stderr || '', err });
      }
    );
  });
}

// 统一走 PowerShell 并强制 UTF-8，避免中文路径在 OEM 代码页下变成乱码
function wrapScript(script) {
  return [
    '[Console]::OutputEncoding=[Text.Encoding]::UTF8;',
    '$OutputEncoding=[Text.Encoding]::UTF8;',
    script,
  ].join('\n');
}

async function psText(script) {
  const r = await execFileP('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-Command',
    wrapScript(script),
  ]);
  if (!r.ok) return null;
  const text = r.stdout.replace(/^\uFEFF/, '').trim();
  return text || null;
}

async function psJson(script) {
  const text = await psText(script);
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function quotePs(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

module.exports = { execFileP, psText, psJson, quotePs };
