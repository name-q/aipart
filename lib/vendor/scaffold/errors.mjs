/**
 * 工具的业务错误。problems 列出具体位置与原因，不包含敏感原文。
 * @typedef {{ location: string, reason: string }} Problem
 */
export class ScaffoldError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {Problem[]} [problems]
   */
  constructor(code, message, problems = []) {
    super(message);
    this.name = 'ScaffoldError';
    this.code = code;
    this.problems = problems;
  }
}

export function isAbortError(error) {
  return error?.name === 'AbortError';
}
