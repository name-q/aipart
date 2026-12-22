// 生成逻辑的公开入口。交互（cli/）只调用这里，后续 aipart CLI 可直接复用。

export { loadTemplate, packTemplate, defaultRecordPath } from './archive.mjs';
export { createPlan, MODES } from './plan.mjs';
export { generate } from './generate.mjs';
export { buildReport } from './report.mjs';
export {
  validateDisplayName,
  validateDirName,
  validatePackageName,
  validateParentDir,
  syncPackageName,
} from './inputs.mjs';
export { ScaffoldError } from './errors.mjs';
