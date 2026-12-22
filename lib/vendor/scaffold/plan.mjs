// 生成预览：根据模板与用户输入计算最终路径、文件清单、替换位置、冲突与将要执行的步骤。
// 预览带一个确认指纹。任意输入、目标状态或模板变化都会改变指纹，旧确认随即失效。

import { canonicalJson, sha256 } from './digest.mjs';
import { ScaffoldError } from './errors.mjs';
import {
  inspectTarget,
  targetProblem,
  validateDirName,
  validateDisplayName,
  validatePackageName,
  validateParentDir,
} from './inputs.mjs';
import { applyReplacements } from './replace.mjs';
import { describeStep } from './steps.mjs';

export const MODES = {
  files: '只生成文件',
  verify: '生成并验证',
};

/**
 * @param {import('./types.mjs').LoadedTemplate} template
 * @param {{ displayName: string, parentDir?: string, dirName: string, packageName: string, mode: 'files' | 'verify' }} input
 */
export async function createPlan(template, input) {
  const problems = [];
  const check = (field, result) => {
    if ('error' in result) problems.push({ location: field, reason: result.error });
    return result.value;
  };
  const displayName = check('工程显示名', validateDisplayName(input.displayName));
  const dirName = check('工程目录名', validateDirName(input.dirName));
  const packageName = check('包标识', validatePackageName(input.packageName));
  const parentDir = check('目标父目录', await validateParentDir(input.parentDir));
  if (!(input.mode in MODES)) problems.push({ location: '执行方式', reason: `未知的执行方式 ${input.mode}` });
  if (problems.length) throw new ScaffoldError('INPUT_INVALID', '输入不合法', problems);

  const target = await inspectTarget(parentDir, dirName);
  const conflict = targetProblem(target);
  if (conflict) throw new ScaffoldError('TARGET_CONFLICT', '目标位置冲突', [{ location: target.path, reason: conflict }]);

  const params = { displayName, dirName, packageName };
  const { files, changes } = applyReplacements(template.files, template.manifest.replacements, params);
  const dirs = new Set();
  for (const f of files) {
    const parts = f.path.split('/');
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
  }

  const allSteps = template.manifest.steps.map((s) => ({
    id: s.id,
    label: s.label,
    ...(s.run ? { run: s.run } : { script: s.script }),
    command: describeStep(s),
    network: s.network === true,
  }));
  const steps = input.mode === 'verify' ? allSteps : [];

  const plan = {
    template: {
      id: template.manifest.id,
      name: template.manifest.name,
      version: template.manifest.version,
      maintainer: template.manifest.maintainer,
      toolchain: template.manifest.toolchain,
      archive: template.source.archivePath,
      archiveSha256: template.digest.archiveSha256,
      contentSha256: template.digest.contentSha256,
    },
    params,
    mode: input.mode,
    target: { parentDir, path: target.path, state: target.state },
    fileCount: files.length,
    dirCount: dirs.size,
    changes,
    rules: template.manifest.rules,
    allSteps,
    steps,
  };
  plan.fingerprint = sha256(canonicalJson({ ...plan, fingerprint: undefined })).slice(0, 16);
  return { plan, files };
}
