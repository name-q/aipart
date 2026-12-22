// 本机项目关联：本地目录 ↔ 平台项目。
// - 按平台实例、账号、组织、Git 实例、平台项目、仓库原生标识、工作区与规范化相对目录隔离记录。
// - 绝对路径只留在本机，不发送给平台；不修改业务项目内的任何文件。
// - 账号、组织、实例变化后，旧关联不生效（只在原范围内可见），需要重新选择并确认。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from './files.js';

const linksFile = 'links.json';

// 规范化仓库内相对目录：去掉首尾与重复的 /、. 段。绝对路径、..、反斜杠返回 null。
export function normalizeDir(raw) {
  if (typeof raw !== 'string' || raw.startsWith('/') || raw.includes('\\') || raw.includes('\0')) return null;
  const parts = [];
  for (const seg of raw.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') return null;
    parts.push(seg);
  }
  return parts.length ? parts.join('/') : null;
}

// path 是否等于 base 或位于其下（按段比较，web2 不属于 web）。
export const within = (dir, base) => dir === base || dir.startsWith(base + '/');

// 当前目录所在的 Git 仓库根。不在仓库中返回 null。
export function repoRoot(cwd) {
  try {
    const top = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return top ? fs.realpathSync(top) : null;
  } catch {
    return null;
  }
}

// 当前目录相对仓库根的路径，用于推荐作用目录。
export function relativeFrom(root, cwd) {
  const rel = path.relative(root, fs.realpathSync(cwd)).split(path.sep).join('/');
  return rel && !rel.startsWith('..') ? normalizeDir(rel) : null;
}

// 作用目录必须存在、是目录，且链接解析后仍在仓库内。
export function checkDir(root, dir) {
  const full = path.join(root, ...dir.split('/'));
  let real;
  try {
    real = fs.realpathSync(full);
  } catch {
    return 'missing';
  }
  if (real !== root && !real.startsWith(root + path.sep)) return 'escapes';
  if (!fs.statSync(real).isDirectory()) return 'notDirectory';
  return null;
}

export function readLinks() {
  const data = readJson(linksFile);
  return Array.isArray(data?.links) ? data.links : [];
}

const writeLinks = (links) => writeJson(linksFile, { version: 1, links });

// 会话范围：实例 + 账号 + 组织。
export const scopeOf = (session) => ({
  instance_id: session.target.instance.id,
  user_id: session.user?.id,
  org_id: session.org?.id,
});

const inScope = (link, scope) =>
  link.instance_id === scope.instance_id && link.user_id === scope.user_id && link.org_id === scope.org_id;

// 同一工作区目录在当前范围内的关联。
export function findLink(scope, workspace, dir) {
  return readLinks().find((l) => inScope(l, scope) && l.workspace === workspace && l.dir === dir) ?? null;
}

// 当前工作区在当前范围内的全部关联。
export const workspaceLinks = (scope, workspace) =>
  readLinks().filter((l) => inScope(l, scope) && l.workspace === workspace);

// 当前工作区在其他范围（其他账号、组织或实例）留下的关联：只提示，不生效。
export const isolatedLinks = (scope, workspace) =>
  readLinks().filter((l) => !inScope(l, scope) && l.workspace === workspace);

export const scopeLinks = (scope) => readLinks().filter((l) => inScope(l, scope));

// 写入关联。同一范围、工作区、目录只保留一条；同一映射重复确认不增加记录。
export function saveLink(scope, workspace, dir, project) {
  const links = readLinks();
  const now = new Date().toISOString();
  const index = links.findIndex((l) => inScope(l, scope) && l.workspace === workspace && l.dir === dir);
  const previous = index >= 0 ? links[index] : null;
  const same =
    previous &&
    previous.project_id === project.project_id &&
    previous.repo_native_id === project.repo_native_id &&
    previous.git_instance_id === project.git_instance.id;
  const link = {
    ...scope,
    git_instance_id: project.git_instance.id,
    git_instance_name: project.git_instance.name,
    project_id: project.project_id,
    project_name: project.name,
    repo_native_id: project.repo_native_id,
    workspace,
    dir,
    access: project.access,
    demo_mapping: project.demo_mapping,
    linked_at: same ? previous.linked_at : now,
    verified_at: now,
    state: 'ok',
  };
  if (index >= 0) links[index] = link;
  else links.push(link);
  writeLinks(links);
  return { link, previous, same: Boolean(same) };
}

export function removeLink(scope, workspace, dir) {
  const links = readLinks();
  const next = links.filter((l) => !(inScope(l, scope) && l.workspace === workspace && l.dir === dir));
  writeLinks(next);
  return links.length - next.length;
}

// 更新核对结果：ok、needs_recheck（目录移动或不可用）、no_access（权限已收回）。
export function markLink(link, state, extra = {}) {
  const links = readLinks().map((l) =>
    inScope(l, link) && l.workspace === link.workspace && l.dir === link.dir
      ? { ...l, ...extra, state, ...(state === 'ok' ? { verified_at: new Date().toISOString() } : {}) }
      : l,
  );
  writeLinks(links);
}

// 退出后清理私有缓存：项目名称等只在登录范围内展示的信息。关联本身保留为待复核状态。
export function forgetPrivate(scope) {
  const links = readLinks().map((l) =>
    inScope(l, scope) ? { ...l, state: l.state === 'ok' ? 'needs_recheck' : l.state } : l,
  );
  writeLinks(links);
}
