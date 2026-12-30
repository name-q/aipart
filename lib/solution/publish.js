// 方案发布与冻结载荷获取客户端（aipart publish）：
// - 仅读取审阅后的本地明文草稿目录，绝不存在读取原始会话记录或工作区 Git Diff 的代码路径（A02）。
// - 新方案默认私有（private），支持完整语义化版本与网络重试幂等保持。
// - 获取消费载荷接口物理排除展示层文档并校验 payload_digest（A04）。
import fs from 'node:fs';
import path from 'node:path';
import {
  computePayloadDigest,
  readDraft,
  scanDraftSecrets,
  suggestNextVersion,
  validSemver,
  validSlug,
} from './draft.js';

export const PUBLISH_SOLUTION_PATH = '/api/v1/solutions/publish';

export function buildPublishRequest(
  draftDir,
  { namespace, slug, version, visibility, includeValidation = true } = {},
) {
  const draft = readDraft(draftDir);
  const lastPublished = draft.meta?.last_published ?? null;

  const effectiveSlug = slug ? slug.trim().toLowerCase() : draft.payload.slug;
  if (!validSlug(effectiveSlug)) {
    throw Error(`方案地址标识无效：${effectiveSlug}`);
  }

  let effectiveVersion = version ? version.trim() : draft.payload.version;
  if (
    !version &&
    lastPublished &&
    lastPublished.version === effectiveVersion &&
    lastPublished.payload_digest &&
    lastPublished.payload_digest !== draft.payloadDigest
  ) {
    // 载荷已修改且未手工指定新版本时，自动建议递增补丁版本号
    effectiveVersion = suggestNextVersion(lastPublished.version, 'patch');
  }
  if (!validSemver(effectiveVersion)) {
    throw Error(`发布版本号必须为 major.minor.patch 格式：${effectiveVersion}`);
  }

  const effectiveVisibility =
    visibility ?? lastPublished?.visibility ?? 'private';
  if (!['private', 'public'].includes(effectiveVisibility)) {
    throw Error(`可见性只能是 private 或 public：${effectiveVisibility}`);
  }

  const payload = {
    schema: draft.payload.schema,
    summary: draft.payload.summary,
    environment: draft.payload.environment,
    parameters: draft.payload.parameters,
    constraints: draft.payload.constraints,
    scaffolds: draft.payload.scaffolds,
    steps: draft.payload.steps,
    checks: draft.payload.checks,
    ...(draft.payload.derived_from ? { derived_from: draft.payload.derived_from } : {}),
  };

  // 服务端按 (solution_id, slug, version) 归一化计算 payload_digest，同步对齐版本与 slug 后再核对验证摘要
  const normalizedForDigest = {
    ...payload,
    solution_id: draft.payload.solution_id,
    slug: effectiveSlug,
    version: effectiveVersion,
  };
  const expectedDigest = computePayloadDigest(normalizedForDigest);

  let authorValidation = null;
  let skippedStaleValidation = draft.validationStale;
  if (includeValidation && draft.authorValidation) {
    if (draft.authorValidation.payload_digest === expectedDigest) {
      authorValidation = {
        payload_digest: expectedDigest,
        submitted_at: draft.authorValidation.submitted_at,
        environment: draft.authorValidation.environment,
        checks: draft.authorValidation.checks,
      };
    } else {
      skippedStaleValidation = true;
    }
  }

  const requestBody = {
    solution_id: draft.payload.solution_id,
    ...(namespace ? { namespace: namespace.trim().replace(/^@/, '').toLowerCase() } : {}),
    slug: effectiveSlug,
    version: effectiveVersion,
    visibility: effectiveVisibility,
    presentation: {
      title: draft.presentation.title,
      background_md: draft.presentation.background_md,
      scenarios_md: draft.presentation.scenarios_md,
    },
    payload,
    ...(authorValidation ? { author_validation: authorValidation } : {}),
  };

  return {
    requestBody,
    expectedDigest,
    draft,
    secretWarnings: scanDraftSecrets(draftDir),
    skippedStaleValidation,
  };
}

export async function publishSolutionDraft(
  draftDir,
  {
    requestFn,
    instance = '',
    namespace,
    slug,
    version,
    visibility,
    includeValidation = true,
  } = {},
) {
  if (typeof requestFn !== 'function') throw Error('缺少 Platform 请求执行器');
  const built = buildPublishRequest(draftDir, {
    namespace,
    slug,
    version,
    visibility,
    includeValidation,
  });

  // 同步落盘当前确定的发布版本号与 slug，确保网络超时后重试使用完全一致的版本身份
  const manifestPath = path.join(draftDir, 'payload', 'manifest.json');
  const rawManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (
    rawManifest.version !== built.requestBody.version ||
    rawManifest.slug !== built.requestBody.slug
  ) {
    rawManifest.version = built.requestBody.version;
    rawManifest.slug = built.requestBody.slug;
    fs.writeFileSync(manifestPath, JSON.stringify(rawManifest, null, 2) + '\n', 'utf8');
  }

  const response = await requestFn(PUBLISH_SOLUTION_PATH, 'POST', built.requestBody);
  const data = response?.data ?? response;
  if (!data?.solution_id || !data?.version || !data?.payload_digest) {
    throw Error('Platform 返回的方案发布结果不完整');
  }

  const metaPath = path.join(draftDir, '.draft-meta.json');
  const prevMeta = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, 'utf8')) : {};
  const nextMeta = {
    ...prevMeta,
    solution_id: data.solution_id,
    slug: data.slug || built.requestBody.slug,
    version: data.version,
    last_published: {
      instance,
      solution_id: data.solution_id,
      namespace: data.namespace,
      slug: data.slug || built.requestBody.slug,
      address: data.address,
      version: data.version,
      visibility: data.visibility,
      payload_digest: data.payload_digest,
      published_at: new Date().toISOString(),
    },
  };
  fs.writeFileSync(metaPath, JSON.stringify(nextMeta, null, 2) + '\n', 'utf8');

  return {
    result: data,
    secretWarnings: built.secretWarnings,
    skippedStaleValidation: built.skippedStaleValidation,
  };
}

export function parseSolutionAddress(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) throw Error('请指定方案地址（如 @namespace/solution 或 @namespace/solution@1.0.0）');
  let target = trimmed;
  let version = null;
  const atVersionIdx = trimmed.lastIndexOf('@');
  if (atVersionIdx > 0) {
    target = trimmed.slice(0, atVersionIdx);
    version = trimmed.slice(atVersionIdx + 1).trim();
    if (!validSemver(version)) {
      throw Error(`版本号必须为 major.minor.patch 格式：${version}`);
    }
  }
  if (target.includes('/')) {
    const [nsRaw, slugRaw, extra] = target.split('/');
    const ns = nsRaw.replace(/^@/, '').trim().toLowerCase();
    const slug = (slugRaw ?? '').trim().toLowerCase();
    if (extra || !ns || !slug) throw Error(`方案地址格式无效：${trimmed}`);
    return { kind: 'ref', namespace: ns, slug, version };
  }
  return { kind: 'id', solutionId: target.replace(/^@/, ''), version };
}

export async function fetchFrozenSolutionPayload(rawAddress, { requestFn } = {}) {
  if (typeof requestFn !== 'function') throw Error('缺少 Platform 请求执行器');
  const parsed = parseSolutionAddress(rawAddress);
  const qs = parsed.version ? `?version=${encodeURIComponent(parsed.version)}` : '';
  const apiPath =
    parsed.kind === 'ref'
      ? `/api/v1/solutions/by-ref/${encodeURIComponent(parsed.namespace)}/${encodeURIComponent(parsed.slug)}/payload${qs}`
      : `/api/v1/solutions/${encodeURIComponent(parsed.solutionId)}/payload${qs}`;

  const response = await requestFn(apiPath, 'GET');
  const data = response?.data ?? response;
  if (!data?.payload || data.payload.schema !== 'aipart-solution/v1') {
    throw Error('下载的方案冻结载荷协议不匹配');
  }
  // 校验物理隔离与摘要完整性：消费端绝不接收展示文档，且载荷摘要必须匹配
  if ('presentation' in data || 'background_md' in data || 'scenarios_md' in data) {
    throw Error('消费端载荷接口违反物理隔离，包含网页展示文档字段');
  }
  const actualDigest = computePayloadDigest(data.payload);
  if (data.payload_digest && actualDigest !== data.payload_digest) {
    throw Error('下载的方案冻结载荷摘要校验失败');
  }
  return data;
}
