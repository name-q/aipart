// 模板档案（template.json）结构校验。

import { ScaffoldError } from './errors.mjs';
import { checkRelativePath } from './policy.mjs';

export const MANIFEST_SCHEMA = 'aipart.template/v1';
export const MANIFEST_FILE = 'template.json';

/** 工具支持的替换方式。 */
export const REPLACEMENT_KINDS = new Set(['json', 'html-title', 'markdown-heading']);
export const PARAM_KEYS = new Set(['displayName', 'dirName', 'packageName']);
/** 工具支持的执行步骤。install 固定为按锁文件安装，其余只能运行 package.json 中的同名脚本。 */
const RUN_KINDS = new Set(['install']);

const ID_RE = /^[a-z][a-z0-9-]{1,63}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+$/;

/**
 * @returns {import('./types.mjs').Manifest}
 */
export function validateManifest(value) {
  const problems = [];
  const fail = (location, reason) => problems.push({ location: `${MANIFEST_FILE}${location}`, reason });

  if (!value || typeof value !== 'object') {
    throw new ScaffoldError('MANIFEST_INVALID', '模板档案无效', [{ location: MANIFEST_FILE, reason: '不是 JSON 对象' }]);
  }
  if (value.schema !== MANIFEST_SCHEMA) fail('#/schema', `不支持的档案格式，需要 ${MANIFEST_SCHEMA}`);
  if (typeof value.id !== 'string' || !ID_RE.test(value.id)) fail('#/id', '模板标识应为小写字母开头的字母、数字、短横线');
  if (typeof value.name !== 'string' || !value.name.trim()) fail('#/name', '缺少模板名称');
  if (typeof value.version !== 'string' || !SEMVER_RE.test(value.version)) fail('#/version', '版本号应为 x.y.z');
  if (typeof value.maintainer !== 'string' || !value.maintainer.trim()) fail('#/maintainer', '缺少维护团队');
  if (value.filesDir !== 'files') fail('#/filesDir', '模板源目录固定为 files');
  if (!value.toolchain?.node || !value.toolchain?.pnpm) fail('#/toolchain', '缺少 Node.js 或 pnpm 版本范围');
  if (!value.dependencySource?.lockfile) fail('#/dependencySource/lockfile', '缺少锁文件声明');
  if (!Array.isArray(value.rules)) fail('#/rules', '缺少规则引用清单');

  const replacements = Array.isArray(value.replacements) ? value.replacements : (fail('#/replacements', '缺少替换声明'), []);
  replacements.forEach((r, i) => {
    const at = `#/replacements/${i}`;
    const pathProblem = checkRelativePath(r?.file);
    if (pathProblem) fail(`${at}/file`, pathProblem);
    if (!REPLACEMENT_KINDS.has(r?.kind)) fail(`${at}/kind`, `不支持的替换方式 ${r?.kind}`);
    if (!PARAM_KEYS.has(r?.param)) fail(`${at}/param`, `未知参数 ${r?.param}`);
    if (r?.kind === 'json' && (typeof r.pointer !== 'string' || !r.pointer.startsWith('/'))) {
      fail(`${at}/pointer`, 'JSON 替换需要以 / 开头的 pointer');
    }
  });

  const renames = Array.isArray(value.renames) ? value.renames : (fail('#/renames', '缺少文件改名声明'), []);
  if (renames.length > 0) fail('#/renames', '首版工具不支持文件改名声明');

  const steps = Array.isArray(value.steps) ? value.steps : (fail('#/steps', '缺少执行步骤声明'), []);
  const ids = new Set();
  steps.forEach((s, i) => {
    const at = `#/steps/${i}`;
    if (typeof s?.id !== 'string' || ids.has(s.id)) fail(`${at}/id`, '步骤标识缺失或重复');
    ids.add(s?.id);
    if (typeof s?.label !== 'string') fail(`${at}/label`, '缺少步骤名称');
    const hasRun = s?.run !== undefined;
    const hasScript = s?.script !== undefined;
    if (hasRun === hasScript) fail(at, '步骤必须且只能声明 run 或 script 之一');
    if (hasRun && !RUN_KINDS.has(s.run)) fail(`${at}/run`, `未知的内置步骤 ${s.run}`);
    if (hasScript && (typeof s.script !== 'string' || !/^[a-z][a-z0-9:-]*$/.test(s.script))) fail(`${at}/script`, '脚本名无效');
  });
  if (steps[0] && steps[0].run !== 'install') fail('#/steps/0', '第一个步骤必须是依赖安装');

  if (problems.length) throw new ScaffoldError('MANIFEST_INVALID', '模板档案无效', problems);
  return value;
}

/** 档案中需要运行的 package.json 脚本名。 */
export function declaredScripts(manifest) {
  return manifest.steps.filter((s) => s.script).map((s) => s.script);
}
