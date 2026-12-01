'use strict';

// 极简 Valve KeyValues(VDF) 解析器，够用于 libraryfolders.vdf 与 appmanifest_*.acf
function tokenize(text) {
  const tokens = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\uFEFF' || ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i += 1;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '{' || ch === '}') {
      tokens.push(ch);
      i += 1;
      continue;
    }
    if (ch === '"') {
      i += 1;
      let value = '';
      while (i < text.length) {
        const c = text[i];
        if (c === '\\' && i + 1 < text.length) {
          value += text[i + 1];
          i += 2;
          continue;
        }
        if (c === '"') {
          i += 1;
          break;
        }
        value += c;
        i += 1;
      }
      tokens.push(value);
      continue;
    }
    let bare = '';
    while (i < text.length && !/[\s{}"]/.test(text[i])) {
      bare += text[i];
      i += 1;
    }
    tokens.push(bare);
  }
  return tokens;
}

function parseVdf(text) {
  const tokens = tokenize(text);
  let i = 0;

  function parseObject() {
    const obj = {};
    while (i < tokens.length) {
      const key = tokens[i];
      if (key === '}') {
        i += 1;
        return obj;
      }
      i += 1;
      if (tokens[i] === '{') {
        i += 1;
        obj[key] = parseObject();
      } else {
        obj[key] = tokens[i] ?? '';
        i += 1;
      }
    }
    return obj;
  }

  if (tokens[0] === '{') {
    i += 1;
    return parseObject();
  }
  return parseObject();
}

module.exports = { parseVdf };
