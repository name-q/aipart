import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zh from '../lib/i18n/zh/index.js';
import en from '../lib/i18n/en/index.js';
import { setLocale, t, translator } from '../lib/i18n/index.js';

function flatten(node, prefix = '', out = new Map()) {
  for (const [key, value] of Object.entries(node)) {
    const name = prefix ? prefix + '.' + key : key;
    if (value && typeof value === 'object' && !Array.isArray(value))
      flatten(value, name, out);
    else out.set(name, value);
  }
  return out;
}
const placeholders = (value) =>
  typeof value === 'function'
    ? 'fn'
    : [...new Set(String(value).match(/\{\w+\}/g) ?? [])].sort().join(',');

test('中英文目录的键和占位符一致', () => {
  const a = flatten(zh);
  const b = flatten(en);
  assert.deepEqual([...b.keys()].filter((k) => !a.has(k)), [], '英文多出的键');
  assert.deepEqual([...a.keys()].filter((k) => !b.has(k)), [], '缺少英文的键');
  for (const [key, value] of a) {
    const other = b.get(key);
    assert.equal(Array.isArray(other), Array.isArray(value), key + ' 类型不同');
    assert.equal(placeholders(other), placeholders(value), key + ' 占位符不同');
  }
});

test('代码里引用的文字键都存在', () => {
  const keys = flatten(zh);
  const missing = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'i18n') walk(file);
      } else if (file.endsWith('.js'))
        for (const [, key] of fs
          .readFileSync(file, 'utf8')
          .matchAll(/\b(?:t|tr|text)\(\s*'([a-z][\w]*(?:\.[\w]+)+)'/g))
          if (!keys.has(key)) missing.push(file + ': ' + key);
    }
  };
  walk(new URL('../lib', import.meta.url).pathname);
  assert.deepEqual(missing, []);
});

test('按语言取词，缺少的键原样返回', () => {
  assert.equal(translator('zh')('missing.key'), 'missing.key');
  setLocale('en');
  try {
    assert.equal(typeof t('missing.key'), 'string');
  } finally {
    setLocale('zh');
  }
  assert.throws(() => setLocale('fr'));
});
