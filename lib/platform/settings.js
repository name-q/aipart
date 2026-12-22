// 连接设置：只用于定位 Platform，不含任何凭据。
// - 运行时导入（aipart platform import）或企业预置（环境变量 AIPART_PLATFORM_SETTINGS 指向的文件），两者格式相同。
// - 发现个人令牌、网页登录凭据、共享口令、模型密钥、仓库凭据等字段时整份拒绝，提示里只给字段位置，不回显内容。
// - 服务地址只接受 https；演示环境（dev、test）允许显式配置的本机回环地址。
import fs from 'node:fs';
import { readJson, removeJson, writeJson } from './files.js';

export const settingsFormat = 'aipart.platform-connection/v1';
// 本 CLI 实现的平台协议版本
export const cliProtocol = 1;
const settingsFile = 'settings.json';
const maxBytes = 64 * 1024;
const demoEnvironments = ['dev', 'test'];
const loopbackHosts = ['127.0.0.1', 'localhost', '[::1]'];

export class SettingsError extends Error {
  constructor(code, params = {}) {
    super(code);
    this.name = 'SettingsError';
    this.code = code;
    this.params = params;
  }
}

// 键名像凭据的字段
const forbiddenKey =
  /(token|passw|secret|cookie|credential|api[-_]?key|private[-_]?key|access[-_]?key|session|bearer|authorization|auth[-_]?code|pat$)/i;
// 值像凭据的字段（模型密钥、Git 令牌、JWT、私钥等）
const forbiddenValue = [
  /^sk-[\w-]{16,}/,
  /^gh[pousr]_[A-Za-z0-9]{20,}/,
  /^github_pat_/,
  /^glpat-/,
  /^xox[abpr]-/,
  /^AKIA[0-9A-Z]{16}$/,
  /^eyJ[\w-]{8,}\.[\w-]{8,}\./,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

// 找出所有疑似凭据的字段位置，不返回字段值。
export function forbiddenFields(node, at = []) {
  if (Array.isArray(node))
    return node.flatMap((item, index) => forbiddenFields(item, [...at, String(index)]));
  if (node && typeof node === 'object')
    return Object.entries(node).flatMap(([key, value]) => {
      const here = [...at, key];
      if (forbiddenKey.test(key)) return [here.join('.')];
      return forbiddenFields(value, here);
    });
  if (typeof node === 'string' && forbiddenValue.some((re) => re.test(node.trim())))
    return [at.join('.')];
  return [];
}

const known = {
  '': ['format', 'instance', 'org', 'auth', 'protocol'],
  instance: ['id', 'url', 'environment'],
  org: ['id', 'name'],
  auth: ['issuer', 'client_id', 'flow'],
  protocol: ['min', 'max'],
};

const plainText = (value, max) =>
  typeof value === 'string' && value.trim() && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
const identifier = (value) => typeof value === 'string' && /^[\w.-]{1,64}$/.test(value);

// 校验服务地址：只要协议、主机和端口，不允许账号、查询参数和片段。
function serviceUrl(raw, environment, field) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new SettingsError('invalid', { field });
  }
  if (url.username || url.password || url.search || url.hash)
    throw new SettingsError('invalid', { field });
  const loopback = loopbackHosts.includes(url.hostname);
  if (url.protocol === 'http:') {
    if (!loopback || !demoEnvironments.includes(environment))
      throw new SettingsError('insecure', { field });
  } else if (url.protocol !== 'https:') throw new SettingsError('invalid', { field });
  return url.origin + url.pathname.replace(/\/+$/, '');
}

// 解析并校验设置文本，返回规范化后的设置。
export function parseSettings(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new SettingsError('notJson');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new SettingsError('format');
  const secrets = forbiddenFields(data);
  if (secrets.length) throw new SettingsError('forbidden', { fields: secrets });
  if (data.format !== settingsFormat) throw new SettingsError('format');

  for (const [section, keys] of Object.entries(known)) {
    const node = section ? data[section] : data;
    if (!node || typeof node !== 'object' || Array.isArray(node))
      throw new SettingsError('invalid', { field: section });
    const extra = Object.keys(node).filter((key) => !keys.includes(key));
    if (extra.length)
      throw new SettingsError('unknownField', { field: (section ? section + '.' : '') + extra[0] });
  }

  const { instance, org, auth, protocol } = data;
  if (!identifier(instance.id)) throw new SettingsError('invalid', { field: 'instance.id' });
  if (!identifier(instance.environment))
    throw new SettingsError('invalid', { field: 'instance.environment' });
  if (!identifier(org.id)) throw new SettingsError('invalid', { field: 'org.id' });
  if (!plainText(org.name, 100)) throw new SettingsError('invalid', { field: 'org.name' });
  if (!/^[\w-]{1,64}$/.test(auth.client_id ?? ''))
    throw new SettingsError('invalid', { field: 'auth.client_id' });
  if (auth.flow !== 'authorization_code_pkce_loopback')
    throw new SettingsError('invalid', { field: 'auth.flow' });
  if (!Number.isInteger(protocol.min) || !Number.isInteger(protocol.max) || protocol.min > protocol.max)
    throw new SettingsError('invalid', { field: 'protocol' });
  if (cliProtocol < protocol.min || cliProtocol > protocol.max)
    throw new SettingsError('protocol', { min: protocol.min, max: protocol.max, cli: cliProtocol });

  return {
    format: settingsFormat,
    instance: {
      id: instance.id,
      url: serviceUrl(instance.url, instance.environment, 'instance.url'),
      environment: instance.environment,
    },
    org: { id: org.id, name: org.name.trim() },
    auth: {
      issuer: serviceUrl(auth.issuer, instance.environment, 'auth.issuer'),
      client_id: auth.client_id,
      flow: auth.flow,
    },
    protocol: { min: protocol.min, max: protocol.max },
  };
}

// 读取设置文件：只接受不大的普通文件。
export function readSettingsFile(file) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    throw new SettingsError('fileMissing');
  }
  if (!stat.isFile() || stat.size > maxBytes) throw new SettingsError('fileInvalid');
  return fs.readFileSync(file, 'utf8');
}

// 当前生效的设置：优先运行时导入的，其次企业预置的。
export function loadSettings(env = process.env) {
  const saved = readJson(settingsFile);
  if (saved) {
    try {
      return { settings: parseSettings(JSON.stringify(saved)), source: 'imported' };
    } catch (error) {
      return { settings: null, source: 'imported', error };
    }
  }
  const preset = env.AIPART_PLATFORM_SETTINGS;
  if (preset) {
    try {
      return { settings: parseSettings(readSettingsFile(preset)), source: 'preset' };
    } catch (error) {
      return { settings: null, source: 'preset', error };
    }
  }
  return { settings: null, source: null };
}

export const saveSettings = (settings) => writeJson(settingsFile, settings);
export const removeSettings = () => removeJson(settingsFile);

// 授权目标：实例、地址、组织、发行方、客户端。任何一项变化都要重新确认并重新授权。
export const targetFields = [
  ['instance.id', (s) => s.instance.id],
  ['instance.url', (s) => s.instance.url],
  ['instance.environment', (s) => s.instance.environment],
  ['org.id', (s) => s.org.id],
  ['org.name', (s) => s.org.name],
  ['auth.issuer', (s) => s.auth.issuer],
  ['auth.client_id', (s) => s.auth.client_id],
  ['protocol', (s) => s.protocol.min + '–' + s.protocol.max],
];

export function diffSettings(before, after) {
  return targetFields
    .map(([field, pick]) => ({ field, before: before ? pick(before) : null, after: pick(after) }))
    .filter((item) => item.before !== item.after);
}

// 会话是否仍属于这份设置的目标（组织名称只用于展示，不参与判断）。
export const sameTarget = (a, b) =>
  a.instance.id === b.instance.id &&
  a.instance.url === b.instance.url &&
  a.org.id === b.org.id &&
  a.auth.issuer === b.auth.issuer &&
  a.auth.client_id === b.auth.client_id;
