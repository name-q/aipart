// 能力市场（Market）：检索、详情、获取固定版本与本机私有缓存。
// - 每次获取都由平台按本人身份实时复查；Web 复制的定位信息只用于定位，不能改变连接地址或提升权限。
// - 制品按平台返回的摘要核验，缺任何文件或摘要不符时立即停止，不使用损坏的缓存。
// - 私有缓存按实例、组织、账号、资产与修订隔离，放在个人目录，不写进业务项目。
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { authorized } from './session.js';
import { platformHome } from './files.js';
import { canonicalJson } from './submission.js';

export class MarketError extends Error {
  constructor(code, params = {}) {
    super(code);
    this.name = 'MarketError';
    this.code = code;
    this.params = params;
  }
}

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

const query = (params) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? '?' + s : '';
};

export async function search(settings, { type, category, stack, primary, q, cursor } = {}) {
  const { data } = await authorized(settings, '/api/v1/market' + query({ type, category, stack, primary, q, cursor }));
  return data;
}

export async function ruleDetail(settings, id, revision) {
  const { data } = await authorized(settings, `/api/v1/market/rules/${encodeURIComponent(id)}` + query({ revision }));
  return data;
}

export async function templateDetail(settings, id, revision) {
  const { data } = await authorized(settings, `/api/v1/market/templates/${encodeURIComponent(id)}` + query({ revision }));
  return data;
}

export async function ruleDiff(settings, id, from, to) {
  const { data } = await authorized(
    settings,
    `/api/v1/market/rules/${encodeURIComponent(id)}/diff` + query({ from, to }),
  );
  return data;
}

// 解析 Web 复制的定位信息。只接受定位字段；实例与组织必须与当前连接一致，否则停止并提示手动切换。
export function parseLocator(text, settings, session) {
  let raw;
  try {
    raw = JSON.parse(String(text).trim());
  } catch {
    throw new MarketError('locatorInvalid');
  }
  const allowed = new Set(['instance_id', 'org_id', 'type', 'id', 'revision']);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new MarketError('locatorInvalid');
  const extra = Object.keys(raw).filter((k) => !allowed.has(k));
  if (extra.length) throw new MarketError('locatorExtra', { fields: extra });
  if (!['rule', 'template'].includes(raw.type) || typeof raw.id !== 'string' || !/^[\w.-]{1,64}$/.test(raw.id))
    throw new MarketError('locatorInvalid');
  if (typeof raw.revision !== 'string' || !/^[\w.-]{1,32}$/.test(raw.revision)) throw new MarketError('locatorInvalid');
  if (raw.instance_id && raw.instance_id !== settings.instance.id)
    throw new MarketError('locatorInstance', { expected: settings.instance.id, got: raw.instance_id });
  const org = session?.org?.id ?? settings.org.id;
  if (raw.org_id && raw.org_id !== org) throw new MarketError('locatorOrg', { expected: org, got: raw.org_id });
  return { type: raw.type, id: raw.id, revision: raw.revision };
}

// ─── 获取与缓存 ───────────────────────────────────

const safe = (s) => String(s).replace(/[^\w.-]/g, '_');

export function cacheDir(scope, type, id, revision) {
  return path.join(
    platformHome(),
    'cache',
    safe(scope.instance_id),
    safe(scope.org_id),
    safe(scope.user_id),
    type,
    safe(id),
    safe(revision),
  );
}

function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(temp, data, { mode: 0o600 });
  fs.renameSync(temp, file);
}

// 规则：平台实时复查后返回固定修订正文与摘要。本机重新计算摘要。
export async function fetchRule(settings, scope, { id, revision, project_id = null, dir = null }) {
  const { data } = await authorized(settings, '/api/v1/market/fetch', {
    method: 'POST',
    body: { type: 'rule', id, revision, project_id, dir },
  });
  if (data.id !== id || String(data.revision) !== String(revision))
    throw new MarketError('revisionChanged', { expected: revision, got: data.revision });
  const actual = sha256(canonicalJson(data.content));
  if (actual !== data.content_sha256) throw new MarketError('digestMismatch', { file: 'content' });
  const dirPath = cacheDir(scope, 'rule', id, revision);
  writeAtomic(path.join(dirPath, 'rule.json'), JSON.stringify(data, null, 2) + '\n');
  return { ...data, cache: dirPath };
}

// 模板：两份配套文件都要取到并核验摘要，缺一不可。旧缓存摘要不符时删除重取。
export async function fetchTemplate(settings, scope, { id, revision }) {
  const { data } = await authorized(settings, '/api/v1/market/fetch', {
    method: 'POST',
    body: { type: 'template', id, revision },
  });
  if (data.id !== id || data.revision !== revision)
    throw new MarketError('revisionChanged', { expected: revision, got: data.revision });
  const dirPath = cacheDir(scope, 'template', id, revision);
  const files = {
    archive: { name: `${id}-${revision}.tgz`, ...data.archive },
    record: { name: `${id}-${revision}.release.json`, ...data.record },
  };
  for (const [key, f] of Object.entries(files)) {
    if (!f.path || !/^[a-f0-9]{64}$/.test(f.sha256 ?? '')) throw new MarketError('artifactIncomplete', { file: key });
    const local = path.join(dirPath, f.name);
    if (fs.existsSync(local)) {
      if (sha256(fs.readFileSync(local)) === f.sha256) {
        f.local = local;
        continue;
      }
      fs.rmSync(local, { force: true });
    }
    const { data: bytes } = await authorized(settings, f.path, { raw: true, timeoutMs: 120000 });
    if (sha256(bytes) !== f.sha256) throw new MarketError('digestMismatch', { file: key });
    writeAtomic(local, bytes);
    f.local = local;
  }
  writeAtomic(path.join(dirPath, 'fetch.json'), JSON.stringify(data, null, 2) + '\n');
  return { ...data, files, cache: dirPath };
}
