// 本机 Git 远端与平台项目对照（06 G11）。
// - 读取本机远端地址时去掉其中的认证信息（用户名、令牌），只保留主机与仓库路径用于比较；
//   比较结果与去敏后的地址只留在本机，不发送给平台。
// - 模拟实例（没有实例地址）的项目只是演示映射，不对照远端。
import { execFileSync } from 'node:child_process';

// 解析远端地址：https://user:token@host/group/repo.git、ssh://git@host:22/group/repo.git、git@host:group/repo.git。
export function parseRemote(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const s = raw.trim();
  let host;
  let repoPath;
  const scp = /^[^@/\s]+@([^:/\s]+):(?!\/)(.+)$/.exec(s);
  if (scp) {
    host = scp[1];
    repoPath = scp[2];
  } else {
    let u;
    try {
      u = new URL(s);
    } catch {
      return null;
    }
    if (!['http:', 'https:', 'ssh:', 'git:'].includes(u.protocol)) return null;
    host = u.hostname;
    repoPath = u.pathname;
  }
  repoPath = repoPath.replace(/^\/+/, '').replace(/\/+$/, '').replace(/\.git$/, '');
  if (!host || !repoPath) return null;
  return { host: host.toLowerCase(), path: repoPath };
}

// 去掉认证信息后的地址，可用于展示。
export const sanitized = (r) => (r ? `${r.host}/${r.path}` : null);

// 仓库根目录下的全部远端（已去敏）。读取失败返回空列表。
export function localRemotes(root) {
  let out;
  try {
    out = execFileSync('git', ['remote', '-v'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return [];
  }
  const seen = new Map();
  for (const line of out.split('\n')) {
    const [name, url] = line.split(/\s+/);
    const r = parseRemote(url);
    if (name && r && !seen.has(name)) seen.set(name, { name, ...r });
  }
  return [...seen.values()];
}

// 对照：
// - demo     模拟实例，演示映射，未验证远程仓库所有权
// - match    本机有远端指向同一实例与仓库路径
// - mismatch 本机远端都不指向该仓库
// - unknown  本机没有可解析的远端，或平台未提供仓库路径
export function compareRemote(root, project) {
  const base = project.git_instance?.base_url;
  if (project.git_instance?.kind === 'mock' || !base) return { result: 'demo', remotes: [] };
  const remotes = localRemotes(root);
  let host;
  try {
    host = new URL(base).hostname.toLowerCase();
  } catch {
    return { result: 'unknown', remotes };
  }
  const expected = (project.repo_path ?? '').replace(/^\/+|\/+$/g, '').replace(/\.git$/, '');
  if (!remotes.length || !expected) return { result: 'unknown', remotes, expected: expected ? `${host}/${expected}` : null };
  const hit = remotes.find((r) => r.host === host && r.path.toLowerCase() === expected.toLowerCase());
  return {
    result: hit ? 'match' : 'mismatch',
    remote: hit?.name ?? null,
    remotes,
    expected: `${host}/${expected}`,
  };
}
