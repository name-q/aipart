// 模板归档：打包与加载。
//
// 归档 = gzip(ustar)，条目按路径排序，固定权限与时间戳。内容：
//   template.json   模板档案
//   files/...       模板源文件与锁文件
//
// 归档自身不含摘要。打包时在归档之外写一份发布记录（文件摘要、文件清单、内容摘要），
// 生成工具加载归档时与发布记录逐项核对，任何不符都在执行模板步骤之前拦截。

import { lstat, readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { basename, join, relative, resolve, sep } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { contentDigest, sha256 } from './digest.mjs';
import { ScaffoldError } from './errors.mjs';
import { MANIFEST_FILE, declaredScripts, validateManifest } from './manifest.mjs';
import {
  LIMITS,
  checkPackageScripts,
  checkRelativePath,
  excludedReason,
  findCaseConflicts,
  scanContent,
} from './policy.mjs';
import { packTar, unpackTar } from './tar.mjs';

export const RECORD_SCHEMA = 'aipart.template-release/v1';
const FILES_PREFIX = 'files/';

function stopIf(problems, code, message) {
  if (problems.length) throw new ScaffoldError(code, message, problems);
}

/** 校验归档条目（打包和加载共用）。 */
function checkEntries(entries, manifest) {
  const problems = [];
  let total = 0;
  for (const { path, data } of entries) {
    const pathProblem = checkRelativePath(path);
    if (pathProblem) {
      problems.push({ location: path, reason: pathProblem });
      continue;
    }
    if (path !== MANIFEST_FILE && !path.startsWith(FILES_PREFIX)) {
      problems.push({ location: path, reason: '不在模板源目录 files/ 内' });
      continue;
    }
    const inner = path.slice(FILES_PREFIX.length);
    const excluded = path === MANIFEST_FILE ? null : excludedReason(inner);
    if (excluded) problems.push({ location: path, reason: excluded });
    if (data.length > LIMITS.maxFileBytes) problems.push({ location: path, reason: '单个文件超过 5 MiB' });
    total += data.length;
    problems.push(...scanContent(path, data));
  }
  if (entries.length > LIMITS.maxFiles) problems.push({ location: '归档', reason: `文件数超过 ${LIMITS.maxFiles}` });
  if (total > LIMITS.maxTotalBytes) problems.push({ location: '归档', reason: '解压后总大小超过 50 MiB' });
  problems.push(...findCaseConflicts(entries.map((e) => e.path)));

  const files = new Map(entries.filter((e) => e.path.startsWith(FILES_PREFIX)).map((e) => [e.path.slice(FILES_PREFIX.length), e.data]));
  const required = ['package.json', manifest.dependencySource.lockfile, ...manifest.replacements.map((r) => r.file)];
  for (const file of new Set(required)) {
    if (!files.has(file)) problems.push({ location: `${FILES_PREFIX}${file}`, reason: '必需文件缺失' });
  }
  if (files.has('package.json')) {
    let pkg = null;
    try {
      pkg = JSON.parse(files.get('package.json').toString('utf8'));
    } catch {
      problems.push({ location: `${FILES_PREFIX}package.json`, reason: '不是有效的 JSON' });
    }
    if (pkg) {
      problems.push(
        ...checkPackageScripts(pkg, declaredScripts(manifest)).map((p) => ({ ...p, location: `${FILES_PREFIX}${p.location}` })),
      );
    }
  }
  return problems;
}

/** 递归收集模板目录下的文件；遇到符号链接或特殊文件直接拦截。 */
async function collect(root) {
  const out = [];
  const problems = [];
  async function walk(dir) {
    const names = (await readdir(dir)).sort();
    for (const name of names) {
      const abs = join(dir, name);
      const rel = relative(root, abs).split(sep).join('/');
      const info = await lstat(abs);
      if (info.isSymbolicLink()) {
        problems.push({ location: rel, reason: '符号链接' });
      } else if (info.isDirectory()) {
        const excluded = excludedReason(`${rel}/x`);
        if (excluded && rel !== 'files') {
          // 排除目录整体跳过，不进入归档（如开发时留下的 node_modules）
          continue;
        }
        await walk(abs);
      } else if (info.isFile()) {
        out.push(rel);
      } else {
        problems.push({ location: rel, reason: '不是普通文件' });
      }
    }
  }
  await walk(root);
  return { paths: out, problems };
}

/**
 * 从模板目录生成归档与发布记录。
 * @returns {Promise<{ archivePath: string, recordPath: string, record: object }>}
 */
export async function packTemplate(templateDir, outDir) {
  const root = resolve(templateDir);
  let manifestRaw;
  try {
    manifestRaw = await readFile(join(root, MANIFEST_FILE), 'utf8');
  } catch {
    throw new ScaffoldError('MANIFEST_MISSING', '找不到模板档案', [{ location: MANIFEST_FILE, reason: '文件不存在' }]);
  }
  const manifest = validateManifest(JSON.parse(manifestRaw));

  const { paths, problems: walkProblems } = await collect(root);
  // 打包时跳过排除项而不是报错：模板目录里可能有本地开发产物，但它们永远不进入归档
  const selected = paths.filter((p) => p === MANIFEST_FILE || (p.startsWith(FILES_PREFIX) && !excludedReason(p.slice(FILES_PREFIX.length))));
  const stray = paths.filter((p) => p !== MANIFEST_FILE && !p.startsWith(FILES_PREFIX) && p !== 'README.md');
  stopIf(
    [...walkProblems, ...stray.map((p) => ({ location: p, reason: '不在模板源目录 files/ 内' }))],
    'ARCHIVE_REJECTED',
    '模板目录包含不允许打包的内容',
  );

  const entries = [];
  for (const path of selected.sort()) entries.push({ path, data: await readFile(join(root, path)) });
  stopIf(checkEntries(entries, manifest), 'ARCHIVE_REJECTED', '模板内容未通过检查');

  const archive = gzipSync(packTar(entries), { level: 9 });
  const fileList = entries.map(({ path, data }) => ({ path, size: data.length, sha256: sha256(data) }));
  const record = {
    schema: RECORD_SCHEMA,
    template: { id: manifest.id, name: manifest.name, version: manifest.version },
    archive: {
      file: `${manifest.id}-${manifest.version}.tgz`,
      size: archive.length,
      sha256: sha256(archive),
      contentSha256: contentDigest(fileList),
    },
    files: fileList,
    packedAt: new Date().toISOString(),
  };

  await mkdir(outDir, { recursive: true });
  const archivePath = join(outDir, record.archive.file);
  const recordPath = join(outDir, `${manifest.id}-${manifest.version}.release.json`);
  await writeFile(archivePath, archive);
  await writeFile(recordPath, `${JSON.stringify(record, null, 2)}\n`);
  return { archivePath, recordPath, record };
}

/** 发布记录默认与归档同目录、同名前缀。 */
export function defaultRecordPath(archivePath) {
  const name = basename(archivePath).replace(/\.tgz$/, '');
  return join(archivePath, '..', `${name}.release.json`);
}

/**
 * 加载并核验归档。核验失败时抛出 ScaffoldError，不执行任何模板内容。
 * @returns {Promise<import('./types.mjs').LoadedTemplate>}
 */
export async function loadTemplate(archivePath, recordPath = defaultRecordPath(archivePath)) {
  let archive;
  let recordRaw;
  try {
    archive = await readFile(archivePath);
  } catch {
    throw new ScaffoldError('ARCHIVE_MISSING', '找不到模板包', [{ location: archivePath, reason: '文件不存在或不可读' }]);
  }
  try {
    recordRaw = await readFile(recordPath, 'utf8');
  } catch {
    throw new ScaffoldError('RECORD_MISSING', '找不到模板包的发布记录', [{ location: recordPath, reason: '文件不存在或不可读' }]);
  }

  let record;
  try {
    record = JSON.parse(recordRaw);
  } catch {
    throw new ScaffoldError('RECORD_INVALID', '发布记录无效', [{ location: recordPath, reason: '不是有效的 JSON' }]);
  }
  if (record?.schema !== RECORD_SCHEMA) {
    throw new ScaffoldError('RECORD_INVALID', '发布记录格式不支持', [{ location: recordPath, reason: `需要 ${RECORD_SCHEMA}` }]);
  }

  const digest = sha256(archive);
  if (digest !== record.archive?.sha256 || archive.length !== record.archive?.size) {
    throw new ScaffoldError('DIGEST_MISMATCH', '模板包摘要与发布记录不符，可能已被修改', [
      { location: archivePath, reason: `摘要 ${digest.slice(0, 12)}… 与记录 ${String(record.archive?.sha256).slice(0, 12)}… 不一致` },
    ]);
  }

  let tar;
  try {
    tar = gunzipSync(archive, { maxOutputLength: LIMITS.maxTotalBytes + 4 * 1024 * 1024 });
  } catch {
    throw new ScaffoldError('ARCHIVE_UNSUPPORTED', '模板包格式不支持', [{ location: archivePath, reason: '不是有效的 gzip，或解压后超过大小上限' }]);
  }
  const rawEntries = unpackTar(tar, { maxEntries: LIMITS.maxFiles + 1 });

  const typeProblems = rawEntries
    .filter((e) => e.type !== '0')
    .map((e) => ({
      location: e.path,
      reason: e.type === '2' ? '符号链接' : e.type === '1' ? '硬链接' : e.type === '5' ? '目录条目' : `不支持的条目类型 ${e.type}`,
    }));
  stopIf(typeProblems, 'ARCHIVE_REJECTED', '模板包含不允许的条目');

  const manifestEntry = rawEntries.find((e) => e.path === MANIFEST_FILE);
  if (!manifestEntry) {
    throw new ScaffoldError('MANIFEST_MISSING', '模板包缺少档案', [{ location: MANIFEST_FILE, reason: '文件不存在' }]);
  }
  let manifestJson;
  try {
    manifestJson = JSON.parse(manifestEntry.data.toString('utf8'));
  } catch {
    throw new ScaffoldError('MANIFEST_INVALID', '模板档案无效', [{ location: MANIFEST_FILE, reason: '不是有效的 JSON' }]);
  }
  const manifest = validateManifest(manifestJson);
  stopIf(checkEntries(rawEntries, manifest), 'ARCHIVE_REJECTED', '模板包未通过检查');

  // 与发布记录逐项核对文件清单
  const expected = new Map((record.files ?? []).map((f) => [f.path, f]));
  const listProblems = [];
  for (const { path, data } of rawEntries) {
    const want = expected.get(path);
    if (!want) listProblems.push({ location: path, reason: '发布记录中没有该文件' });
    else if (want.sha256 !== sha256(data) || want.size !== data.length) listProblems.push({ location: path, reason: '文件摘要与发布记录不符' });
    expected.delete(path);
  }
  for (const path of expected.keys()) listProblems.push({ location: path, reason: '发布记录列出但模板包中缺失' });
  stopIf(listProblems, 'DIGEST_MISMATCH', '模板包内容与发布记录不符');

  if (manifest.id !== record.template?.id || manifest.version !== record.template?.version) {
    throw new ScaffoldError('DIGEST_MISMATCH', '模板包与发布记录的模板标识或版本不一致', [
      { location: MANIFEST_FILE, reason: `${manifest.id}@${manifest.version} 与记录 ${record.template?.id}@${record.template?.version} 不一致` },
    ]);
  }

  const files = rawEntries
    .filter((e) => e.path.startsWith(FILES_PREFIX))
    .map((e) => ({ path: e.path.slice(FILES_PREFIX.length), data: Buffer.from(e.data) }))
    .sort((a, b) => (a.path < b.path ? -1 : 1));

  return {
    manifest,
    files,
    source: { archivePath: resolve(archivePath), recordPath: resolve(recordPath) },
    digest: { archiveSha256: digest, contentSha256: record.archive.contentSha256 },
  };
}
