// 文字目录：界面文字跟随启动参数，项目文档和 AI 任务说明跟随项目语言。
// 文字按领域放在 zh/、en/ 下，键名形如 cli.menu.view；缺少译文时回退到中文。
import zh from './zh/index.js';
import en from './en/index.js';

const catalogs = { zh, en };
export const locales = Object.keys(catalogs);
export const defaultLocale = 'zh';
let current = defaultLocale;

export function setLocale(lang) {
  if (!catalogs[lang]) throw Error('Unsupported language: ' + lang);
  current = lang;
}
export const locale = () => current;
export const isLocale = (value) => Object.hasOwn(catalogs, value);

function lookup(lang, key) {
  let node = catalogs[lang];
  for (const part of key.split('.')) {
    if (node == null || typeof node !== 'object') return undefined;
    node = node[part];
  }
  return node;
}

const fill = (text, params) =>
  params
    ? text.replace(/\{(\w+)\}/g, (all, name) =>
        Object.hasOwn(params, name) ? String(params[name]) : all,
      )
    : text;

// 返回指定语言的取词函数。值可以是字符串、字符串数组或函数。
export function translator(lang = current) {
  return (key, params) => {
    const value = lookup(lang, key) ?? lookup(defaultLocale, key);
    if (value === undefined) return key;
    if (typeof value === 'function') return value(params ?? {});
    if (Array.isArray(value)) return value.map((line) => fill(line, params));
    return fill(value, params);
  };
}

export const t = (key, params) => translator(current)(key, params);
