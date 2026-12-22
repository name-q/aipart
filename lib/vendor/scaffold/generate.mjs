// 生成工程。
//
// 1. 在目标父目录下创建本次任务独有的临时目录（带归属标记），写入替换后的文件；
// 2. 结构校验：逐个文件比对内容摘要，确认没有多出或缺少文件；
// 3. 生成并验证模式下按档案顺序执行步骤，任一步失败即停止，后续步骤记为未执行；
// 4. 交付前再次确认目标安全（目标仍不存在，或仍是预览时确认过的空目录），再改名交付；
// 5. 任何失败、取消或中断：只清理带本次归属标记的临时目录，绝不触碰目标或其他用户文件。

import { randomBytes } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { sha256 } from './digest.mjs';
import { isAbortError, ScaffoldError } from './errors.mjs';
import { inspectTarget } from './inputs.mjs';
import { runStep } from './steps.mjs';

export const OWNER_FILE = '.aipart-scaffold-owner';
export const TEMP_PREFIX = '.aipart-scaffold-';

const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' });

async function listFiles(root) {
  const out = [];
  async function walk(dir) {
    for (const name of await readdir(dir)) {
      const abs = join(dir, name);
      const info = await lstat(abs);
      if (info.isDirectory()) await walk(abs);
      else out.push(relative(root, abs).split(sep).join('/'));
    }
  }
  await walk(root);
  return out.sort();
}

async function verifyStructure(tempDir, files) {
  const expected = new Map(files.map((f) => [f.path, sha256(f.data)]));
  const actual = new Set((await listFiles(tempDir)).filter((p) => p !== OWNER_FILE));
  const problems = [];
  for (const path of actual) if (!expected.has(path)) problems.push({ location: path, reason: '多出了未声明的文件' });
  for (const [path, digest] of expected) {
    if (!actual.has(path)) problems.push({ location: path, reason: '文件缺失' });
    else if (sha256(await readFile(join(tempDir, path))) !== digest) problems.push({ location: path, reason: '文件内容与预期不符' });
  }
  return problems;
}

function diskReason(error) {
  if (error?.code === 'ENOSPC') return '磁盘空间不足';
  if (error?.code === 'EACCES' || error?.code === 'EPERM') return '没有写入权限';
  if (error?.code === 'EDQUOT') return '超出磁盘配额';
  if (error?.code === 'EEXIST') return '目标位置已被占用';
  return `文件系统错误（${error?.code ?? '未知'}）`;
}

/** 只删除带本次任务归属标记的临时目录；无法确认归属时不删除，返回位置。 */
async function cleanupTemp(tempDir, token) {
  let marker;
  try {
    marker = await readFile(join(tempDir, OWNER_FILE), 'utf8');
  } catch (error) {
    if (error?.code !== 'ENOENT') return { cleaned: false, leftover: tempDir };
    // 没有标记：目录不存在，或刚创建尚未写入标记。只删除确为空的目录
    try {
      await rmdir(tempDir);
      return { cleaned: true };
    } catch (e) {
      return e?.code === 'ENOENT' ? { cleaned: true } : { cleaned: false, leftover: tempDir };
    }
  }
  if (marker.trim() !== token) return { cleaned: false, leftover: tempDir };
  try {
    await rm(tempDir, { recursive: true, force: true });
    return { cleaned: true };
  } catch {
    return { cleaned: false, leftover: tempDir };
  }
}

function describeState(state) {
  return { empty: '出现了空目录', nonEmpty: '已被其他内容占用', notDir: '出现了同名文件', caseConflict: '出现了仅大小写不同的目录' }[state] ?? state;
}

/**
 * @param {{ plan: object, files: { path: string, data: Buffer }[] }} prepared createPlan 的结果
 * @param {{ confirmedFingerprint: string, signal?: AbortSignal, onEvent?: (e: object) => void }} options
 */
export async function generate(prepared, { confirmedFingerprint, signal, onEvent = () => {} }) {
  const { plan, files } = prepared;
  if (confirmedFingerprint !== plan.fingerprint) {
    throw new ScaffoldError('CONFIRMATION_STALE', '预览已变化，需要重新确认', [{ location: '确认', reason: '确认的预览与当前预览不一致' }]);
  }

  // 固定顺序的结果清单：未选择的步骤标为 not_selected，选择了但没轮到的标为 not_run
  const results = [{ id: 'files', label: '文件生成', status: 'not_run' }];
  for (const s of plan.allSteps) {
    results.push({ id: s.id, label: s.label, status: plan.steps.some((p) => p.id === s.id) ? 'not_run' : 'not_selected' });
  }
  const resultOf = (id) => results.find((r) => r.id === id);

  const token = randomBytes(12).toString('hex');
  const tempDir = join(plan.target.parentDir, `${TEMP_PREFIX}${plan.params.dirName}-${token.slice(0, 8)}`);
  const redactPaths = [
    [tempDir, `<${plan.params.dirName}>`],
    [plan.target.path, `<${plan.params.dirName}>`],
    [plan.target.parentDir, '<目标父目录>'],
  ];
  let delivered = false;
  let failure = null;
  let cleanup = { cleaned: true };

  try {
    // 1. 写入临时目录并做结构校验
    const fileResult = resultOf('files');
    const started = Date.now();
    onEvent({ type: 'step-start', id: 'files', label: fileResult.label });
    try {
      await mkdir(tempDir);
      await writeFile(join(tempDir, OWNER_FILE), `${token}\n`);
      for (const f of files) {
        if (signal?.aborted) throw abortError();
        const abs = join(tempDir, f.path);
        await mkdir(dirname(abs), { recursive: true });
        await writeFile(abs, f.data, { flag: 'wx' });
      }
      const structure = await verifyStructure(tempDir, files);
      if (structure.length) throw new ScaffoldError('STRUCTURE_INVALID', '生成结果结构校验失败', structure);
      Object.assign(fileResult, { status: 'succeeded', durationMs: Date.now() - started, detail: `${files.length} 个文件` });
    } catch (error) {
      const durationMs = Date.now() - started;
      if (isAbortError(error)) Object.assign(fileResult, { status: 'cancelled', durationMs, reason: '已取消' });
      else if (error instanceof ScaffoldError) Object.assign(fileResult, { status: 'failed', durationMs, reason: error.message, problems: error.problems });
      else Object.assign(fileResult, { status: 'failed', durationMs, reason: diskReason(error) });
      failure = fileResult;
    }
    onEvent({ type: 'step-end', ...fileResult });

    // 2. 按档案顺序执行验证步骤，失败即停
    for (const step of plan.steps) {
      if (failure) break;
      const result = resultOf(step.id);
      onEvent({ type: 'step-start', id: step.id, label: step.label, command: step.command });
      const outcome = await runStep(step, {
        cwd: tempDir,
        signal,
        redactPaths,
        onOutput: (text) => onEvent({ type: 'output', id: step.id, text }),
      });
      Object.assign(result, outcome);
      onEvent({ type: 'step-end', ...result });
      if (outcome.status !== 'succeeded') failure = result;
    }

    // 3. 交付前复查目标，再改名交付
    if (!failure) {
      if (signal?.aborted) throw abortError();
      const now = await inspectTarget(plan.target.parentDir, plan.params.dirName);
      const stillSafe = now.state === 'absent' || (now.state === 'empty' && plan.target.state === 'empty');
      if (!stillSafe) {
        failure = {
          id: 'deliver',
          label: '交付',
          status: 'failed',
          reason: `预览后目标位置发生变化（${describeState(now.state)}），未覆盖任何文件，请重新选择位置`,
        };
      } else {
        if (now.state === 'empty') await rmdir(plan.target.path);
        await rename(tempDir, plan.target.path);
        delivered = true;
        await rm(join(plan.target.path, OWNER_FILE), { force: true });
      }
    }
  } catch (error) {
    failure = {
      id: 'deliver',
      label: '交付',
      status: isAbortError(error) ? 'cancelled' : 'failed',
      reason: isAbortError(error) ? '已取消' : diskReason(error),
    };
  } finally {
    // 临时副本不作为交付结果
    if (!delivered) cleanup = await cleanupTemp(tempDir, token);
  }

  return {
    ok: delivered,
    path: delivered ? plan.target.path : null,
    template: plan.template,
    params: plan.params,
    mode: plan.mode,
    steps: results,
    failure: failure && {
      id: failure.id,
      label: failure.label,
      status: failure.status,
      reason: failure.reason,
      problems: failure.problems,
    },
    cleanup,
  };
}
