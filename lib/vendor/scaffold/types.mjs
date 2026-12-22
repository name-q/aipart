/**
 * 共享类型声明（仅用于 JSDoc）。
 *
 * @typedef {object} Manifest 模板档案
 * @property {string} schema
 * @property {string} id
 * @property {string} name
 * @property {string} version
 * @property {string} maintainer
 * @property {{ node: string, nodeRecommended?: string, pnpm: string }} toolchain
 * @property {{ registry?: string, lockfile: string, buildScripts?: string[] }} dependencySource
 * @property {{ file: string, kind: string, pointer?: string, param: string }[]} replacements
 * @property {{ id: string, label: string, run?: string, script?: string, network?: boolean }[]} steps
 * @property {string[]} rules
 *
 * @typedef {object} LoadedTemplate 已核验的模板
 * @property {Manifest} manifest
 * @property {{ path: string, data: Buffer }[]} files
 * @property {{ archivePath: string, recordPath: string }} source
 * @property {{ archiveSha256: string, contentSha256: string }} digest
 */
export {};
