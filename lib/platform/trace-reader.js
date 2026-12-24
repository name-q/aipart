// 只读辅助：安全读取某条规则对应的本机录制轨迹（避免循环依赖）。
import { readRuleTrace } from '../task/trace.js';

export function readTraceSafe(root, ruleId) {
  try {
    return readRuleTrace(root, ruleId);
  } catch {
    return null;
  }
}
