// Platform 入口：aipart platform <status|import|login|link|unlink|logout|doctor|remove>。
// - 与「连接 AI」完全分开，不在其他命令的启动路径上；没有初始化项目的目录也能登录和诊断。
// - 不上传源码、规则、模型配置或数据库，不调用模型，不修改业务文件。
import path from 'node:path';
import { t } from '../i18n/index.js';
import { confirm, menu, notify, panel, progress, question, tty } from '../ui/index.js';
import { choice } from './prompts.js';
import { PlatformError } from '../platform/client.js';
import {
  checkDir,
  findLink,
  forgetPrivate,
  isolatedLinks,
  markLink,
  normalizeDir,
  relativeFrom,
  removeLink,
  repoRoot,
  saveLink,
  scopeOf,
  within,
  workspaceLinks,
} from '../platform/links.js';
import { compareRemote, sanitized } from '../platform/remote.js';
import { secureStoreAvailable } from '../platform/secure-store.js';
import {
  authorized,
  checkCompatibility,
  clearSession,
  hasCredentials,
  login,
  logout,
  readSession,
  refreshIdentity,
} from '../platform/session.js';
import {
  diffSettings,
  loadSettings,
  parseSettings,
  readSettingsFile,
  removeSettings,
  sameTarget,
  saveSettings,
  SettingsError,
} from '../platform/settings.js';

const time = (value) => (value ? new Date(value).toLocaleString() : t('platform.common.never'));

// 把各类错误换成用户能看懂的一句话，带请求编号；不回显任何秘密。
export function describeError(error) {
  if (error instanceof SettingsError) {
    const params = { ...error.params };
    if (Array.isArray(params.fields)) params.fields = params.fields.join(t('cli.common.listSep'));
    return t('platform.error.' + error.code, params);
  }
  if (error instanceof PlatformError) {
    const base =
      error.kind === 'offline'
        ? t('platform.error.offline')
        : error.code === 'SESSION_REVOKED'
          ? t('platform.error.revoked')
          : error.code === 'SESSION_EXPIRED' || error.code === 'INVALID_GRANT'
            ? t('platform.error.expired')
            : error.code === 'NOT_MEMBER'
              ? t('platform.error.notMember')
              : error.code === 'PROTOCOL_UNSUPPORTED'
                ? t('platform.error.protocol', {
                    min: error.body?.protocol?.min ?? '?',
                    max: error.body?.protocol?.max ?? '?',
                    cli: 1,
                  })
                : error.kind === 'business'
                  ? error.message
                  : t('platform.error.unexpected');
    return error.requestId ? base + ' ' + t('platform.common.requestId', { id: error.requestId }) : base;
  }
  return error?.message ?? String(error);
}

const settingsLines = (s) => [
  t('platform.status.instance', { id: s.instance.id, url: s.instance.url }),
  t('platform.status.environment', { env: s.instance.environment }),
  t('platform.status.org', { name: s.org.name, id: s.org.id }),
  t('platform.status.issuer', { issuer: s.auth.issuer }),
];

export function createPlatform({ root, values }) {
  const json = Boolean(values.json);
  const output = (data, lines, title, tone) => {
    if (json) console.log(JSON.stringify(data, null, 2));
    else panel(title, lines, tone);
  };

  // 当前工作区：Git 仓库根，否则为当前目录。
  const workspace = () => repoRoot(process.cwd()) ?? root;

  function current() {
    const loaded = loadSettings();
    const session = readSession();
    // 会话与设置的目标不一致：旧会话不能直接生效
    const stale = Boolean(session && loaded.settings && !sameTarget(loaded.settings, session.target));
    return { ...loaded, session, stale };
  }

  // ─── status ───────────────────────────────────

  // 本地状态：只读本机文件，不联网。远端最近确认时间单独展示。
  function localStatus() {
    const { settings, source, error, session, stale } = current();
    const ws = workspace();
    const scope = session?.user ? scopeOf(session) : null;
    const links = scope ? workspaceLinks(scope, ws) : [];
    const state = !settings
      ? error
        ? 'invalid'
        : 'unconfigured'
      : !session || stale
        ? 'configured'
        : !hasCredentials(session)
          ? 'expired'
          : links.length
            ? 'linked'
            : 'signedIn';
    return { state, settings, source, error, session, stale, links, workspace: ws };
  }

  function statusLines(s) {
    const lines = [t('platform.state.' + s.state)];
    if (s.error) lines.push(describeError(s.error));
    if (s.settings) lines.push(...settingsLines(s.settings), t('platform.status.source.' + s.source));
    if (s.stale) lines.push(t('platform.status.stale'));
    if (s.session && !s.stale) {
      if (s.session.user)
        lines.push(
          t('platform.status.user', {
            name: s.session.user.display_name,
            role: s.session.org?.role_label ?? '',
          }),
        );
      lines.push(
        t('platform.status.expires', { at: time(s.session.session_expires_at) }),
        t('platform.status.scope.' + (s.session.access_level ?? 'unknown')),
        t('platform.status.storage.' + s.session.storage),
        t('platform.status.verified', { at: time(s.session.verified_at) }),
      );
    }
    for (const link of s.links)
      lines.push(
        t('platform.status.link', {
          dir: link.dir,
          project: link.project_name,
          repo: link.repo_native_id,
          state: t('platform.link.state.' + link.state),
          at: time(link.verified_at),
        }),
      );
    if (s.links.some((l) => l.demo_mapping)) lines.push(t('platform.link.demoNotice'));
    return lines;
  }

  async function status() {
    const started = performance.now();
    const s = localStatus();
    const localMs = Math.round(performance.now() - started);
    const lines = statusLines(s);
    // 本地查询与网络核对分开计时
    lines.push(t('platform.status.localTiming', { ms: localMs }));
    output(
      {
        state: s.state,
        settings: s.settings,
        session: s.session && !s.stale ? s.session : null,
        links: s.links,
        local_ms: localMs,
      },
      lines,
      t('platform.title'),
    );
    if (tty && !json && !values.yes) return statusMenu(s);
  }

  // 交互模式下按状态给出可选动作。
  async function statusMenu(s) {
    const actions = {
      unconfigured: ['import', 'local'],
      invalid: ['import', 'remove', 'local'],
      configured: ['login', 'import', 'remove', 'local'],
      expired: ['login', 'remove', 'local'],
      signedIn: ['link', 'verify', 'logout', 'local'],
      linked: ['verify', 'link', 'unlink', 'logout', 'local'],
    }[s.state];
    const next = await menu(
      t('cli.common.next'),
      actions.map((a) => choice(a, t('platform.action.' + a))),
    );
    if (next === 'import') return importSettings(await question(t('platform.import.askFile')));
    if (next === 'login') return signIn();
    if (next === 'link') return link();
    if (next === 'unlink') return unlink();
    if (next === 'verify') return verifyOnline();
    if (next === 'logout') return signOut();
    if (next === 'remove') return removeConnection();
  }

  // ─── import ───────────────────────────────────

  async function importSettings(file) {
    if (!file) throw Error(t('platform.import.needFile'));
    const before = current();
    let next;
    try {
      next = parseSettings(readSettingsFile(path.resolve(process.cwd(), file)));
    } catch (error) {
      // 整份拒绝，保留旧连接
      throw Error(describeError(error) + ' ' + t('platform.import.keptOld'));
    }
    const changes = diffSettings(before.settings, next);
    if (!changes.length && before.source === 'imported') {
      output({ changed: false, settings: next }, [t('platform.import.same'), ...settingsLines(next)], t('platform.import.title'), 'ok');
      return;
    }
    if (before.settings && changes.length) {
      const lines = changes.map((c) =>
        t('platform.import.diff', { field: c.field, before: c.before ?? '—', after: c.after }),
      );
      const retarget = !sameTarget(before.settings, next);
      if (retarget && before.session) lines.push(t('platform.import.willSignOut'));
      panel(t('platform.import.previewTitle'), lines);
      if (!values.yes) {
        if (!tty) throw Error(t('platform.import.needYes'));
        if (!(await confirm(t('platform.import.confirm')))) {
          notify(t('platform.import.cancelled'));
          return;
        }
      }
      // 目标变化：停用旧连接，旧映射按原范围隔离
      if (retarget && before.session) {
        const result = await logout({ settings: before.settings });
        if (result.remote !== 'revoked') notify(t('platform.logout.remoteUnknown'));
      }
    }
    saveSettings(next);
    // 导入成功不强制登录，不扫描业务代码
    output(
      { changed: true, settings: next },
      [...settingsLines(next), t('platform.import.nextLogin')],
      t('platform.import.done'),
      'ok',
    );
  }

  function requireSettings() {
    const { settings, error } = current();
    if (settings) return settings;
    throw Error(error ? describeError(error) : t('platform.error.noSettings'));
  }

  // ─── login ────────────────────────────────────

  async function signIn() {
    const settings = requireSettings();
    if (!secureStoreAvailable()) notify(t('platform.login.noSecureStore'));
    const headless = process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;
    if (headless) notify(t('platform.login.headless'));
    const controller = new AbortController();
    const onSigint = () => controller.abort();
    process.once('SIGINT', onSigint);
    let result;
    try {
      result = await login(settings, {
        signal: controller.signal,
        onWaiting: ({ url, expiresAt }) =>
          panel(t('platform.login.waitingTitle'), [
            t('platform.status.instance', { id: settings.instance.id, url: settings.instance.url }),
            t('platform.status.org', { name: settings.org.name, id: settings.org.id }),
            t('platform.login.waiting', { at: expiresAt.toLocaleTimeString() }),
            t('platform.login.openManually', { url }),
            t('platform.login.cancelHint'),
          ]),
      });
    } catch (error) {
      throw Error(describeError(error));
    } finally {
      process.removeListener('SIGINT', onSigint);
    }
    if (result.verifyError) {
      // 浏览器已确认，但终端未完成核对：显示未完成，允许重试
      output(
        { connected: false, reason: describeError(result.verifyError) },
        [t('platform.login.notVerified'), describeError(result.verifyError)],
        t('platform.login.incompleteTitle'),
        'warn',
      );
      return;
    }
    const s = result.session;
    const { syncAfterLogin } = await import('./repair.js');
    await syncAfterLogin();
    output(
      { connected: true, session: s },
      [
        t('platform.status.user', { name: s.user.display_name, role: s.org.role_label }),
        t('platform.status.org', { name: s.org.name, id: s.org.id }),
        t('platform.status.expires', { at: time(s.session_expires_at) }),
        t('platform.status.scope.' + (s.access_level ?? 'unknown')),
        t('platform.status.storage.' + s.storage),
        t('platform.login.nextLink'),
      ],
      t('platform.login.connected'),
      'ok',
    );
  }

  // ─── 在线核对 ─────────────────────────────────

  // 核对当前身份与本工作区关联。断网时如实标注远端权限未核对。
  async function verifyOnline({ quiet = false } = {}) {
    const settings = requireSettings();
    const before = readSession();
    if (!before) throw Error(t('platform.error.notLoggedIn'));
    const scope = scopeOf(before);
    let session;
    try {
      session = await progress(t('platform.verify.progress'), () => refreshIdentity(settings));
    } catch (error) {
      if (error instanceof PlatformError && error.kind === 'offline') {
        const lines = [t('platform.verify.offline'), describeError(error)];
        if (!quiet) output({ online: false }, lines, t('platform.verify.title'), 'warn');
        return { online: false };
      }
      // 撤销、过期、成员被移除：本机授权已清除，旧私有项目不再展示
      forgetPrivate(scope);
      throw Error(describeError(error) + ' ' + t('platform.verify.relogin'));
    }
    const ws = workspace();
    const links = workspaceLinks(scopeOf(session), ws);
    const results = [];
    for (const l of links) results.push(await recheck(settings, l));
    if (!quiet)
      output(
        { online: true, session, links: results },
        [
          t('platform.status.user', { name: session.user.display_name, role: session.org.role_label }),
          t('platform.status.verified', { at: time(session.verified_at) }),
          ...results.map((l) =>
            t('platform.status.link', {
              dir: l.dir,
              project: l.project_name,
              repo: l.repo_native_id,
              state: t('platform.link.state.' + l.state),
              at: time(l.verified_at),
            }),
          ),
        ],
        t('platform.verify.title'),
        'ok',
      );
    return { online: true, session, links: results };
  }

  // 复核一条关联：项目仍可见、仓库标识未变、目录仍在授权范围内且本地目录存在。
  async function recheck(settings, l) {
    const dirIssue = checkDir(l.workspace, l.dir);
    if (dirIssue) {
      markLink(l, 'needs_recheck');
      return { ...l, state: 'needs_recheck' };
    }
    try {
      const { data: p } = await authorized(settings, '/api/v1/projects/' + encodeURIComponent(l.project_id));
      const changed = p.repo_native_id !== l.repo_native_id || p.git_instance.id !== l.git_instance_id;
      const allowed = p.grants.some((g) => within(l.dir, g.path));
      // 正式项目：本机远端不再指向平台确认的仓库时需要重新确认
      const remote = compareRemote(l.workspace, p);
      const moved = remote.result === 'mismatch' && l.remote_check === 'match';
      const state = changed || moved ? 'needs_recheck' : allowed ? 'ok' : 'no_access';
      markLink(l, state, { access: p.access, remote_check: remote.result, demo_mapping: remote.result === 'demo' });
      return { ...l, state, access: p.access, remote_check: remote.result };
    } catch (error) {
      if (error instanceof PlatformError && ['NOT_FOUND', 'PROJECT_IN_OTHER_ORG'].includes(error.code)) {
        markLink(l, 'no_access');
        return { ...l, state: 'no_access' };
      }
      throw error;
    }
  }

  // ─── link ─────────────────────────────────────

  async function link(dirArg, projectArg) {
    const settings = requireSettings();
    // 重启后先核对当前身份，不把历史选项当成最新授权
    const check = await verifyOnline({ quiet: true });
    if (!check.online) throw Error(t('platform.link.needOnline'));
    const session = check.session;
    const scope = scopeOf(session);
    const ws = repoRoot(process.cwd());
    if (!ws) {
      output({ linked: false, reason: 'not_in_repo' }, [t('platform.link.notInRepo')], t('platform.link.title'), 'warn');
      return;
    }

    const { data } = await authorized(settings, '/api/v1/projects');
    if (!data.items.length) {
      output({ linked: false, reason: 'no_projects' }, [t('platform.link.noProjects')], t('platform.link.title'), 'warn');
      return;
    }

    // 作用目录：参数，或当前目录相对仓库根的路径
    const suggested = relativeFrom(ws, process.cwd());
    const dir = dirArg !== undefined ? normalizeDir(dirArg) : suggested;
    if (dirArg !== undefined && !dir) throw Error(t('platform.link.badDir'));

    // 候选项目：授权目录覆盖作用目录的项目；说明匹配原因
    const candidates = data.items.map((p) => {
      const covering = dir ? p.grants.filter((g) => within(dir, g.path)) : [];
      return { project: p, covering, reason: covering.length ? 'dirInGrant' : 'dirOutside' };
    });

    let chosen;
    if (projectArg) {
      chosen = candidates.find((c) => c.project.project_id === projectArg || c.project.repo_native_id === projectArg);
      if (!chosen) throw Error(t('platform.link.unknownProject'));
    } else {
      if (!tty) throw Error(t('platform.link.needProject'));
      const picked = await menu(
        t('platform.link.pickProject'),
        [
          ...candidates.map((c) =>
            choice(
              c.project.project_id,
              `${c.project.name}（${t('platform.link.repo', { repo: c.project.repo_native_id })}）`,
              t('platform.link.candidate', {
                org: c.project.org_name,
                git: c.project.git_instance.name,
                grants: c.project.grants.map((g) => g.path).join(t('cli.common.listSep')),
                reason: t('platform.link.reason.' + c.reason, { dir: dir ?? '—' }),
              }),
            ),
          ),
          choice('', t('platform.link.keepUnlinked')),
        ],
      );
      if (!picked) {
        notify(t('platform.link.keptUnlinked'));
        return;
      }
      chosen = candidates.find((c) => c.project.project_id === picked);
    }

    // 目录：必须在授权范围内；多个授权目录时每次选一个
    let target = dir;
    if (!target || !chosen.covering.length) {
      const grants = chosen.project.grants.map((g) => g.path);
      if (!tty || values.yes) throw Error(t('platform.link.outsideGrant', { dir: dir ?? '—', grants: grants.join(t('cli.common.listSep')) }));
      target = await menu(
        t('platform.link.pickDir'),
        grants.map((g) => choice(g, g)),
      );
    }
    const dirIssue = checkDir(ws, target);
    if (dirIssue) throw Error(t('platform.link.dir.' + dirIssue, { dir: target }));
    if (!chosen.project.grants.some((g) => within(target, g.path)))
      throw Error(t('platform.link.outsideGrant', { dir: target, grants: chosen.project.grants.map((g) => g.path).join(t('cli.common.listSep')) }));

    const p = chosen.project;
    const existing = findLink(scope, ws, target);
    const remote = compareRemote(ws, p);
    const lines = [
      t('platform.link.preview.root', { root: ws }),
      t('platform.link.preview.dir', { dir: target }),
      t('platform.link.preview.project', { name: p.name, id: p.project_id }),
      t('platform.link.preview.git', { git: p.git_instance.name, repo: p.repo_native_id }),
      t('platform.link.preview.grants', { grants: p.grants.map((g) => g.path).join(t('cli.common.listSep')) }),
      t('platform.link.preview.access.' + p.access),
    ];
    if (remote.result === 'demo') lines.push(t('platform.link.demoNotice'));
    else
      lines.push(
        t('platform.link.remote.' + remote.result, {
          expected: remote.expected ?? '—',
          remote: remote.remote ?? '',
          local: remote.remotes.map(sanitized).join(t('cli.common.listSep')) || '—',
        }),
      );
    if (existing && existing.project_id !== p.project_id)
      lines.push(t('platform.link.replace', { before: existing.project_name, repo: existing.repo_native_id }));
    if (existing && existing.project_id === p.project_id)
      lines.push(t('platform.link.same', { at: time(existing.verified_at) }));
    panel(t('platform.link.previewTitle'), lines);

    // 即使只有一个候选也须主动确认；本机远端与平台不一致时 --yes 也不能跳过
    if (!values.yes || remote.result === 'mismatch') {
      if (!tty) throw Error(t(remote.result === 'mismatch' ? 'platform.link.remote.needTty' : 'platform.link.needYes'));
      if (!(await confirm(t(remote.result === 'mismatch' ? 'platform.link.remote.confirm' : 'platform.link.confirm')))) {
        notify(t('platform.link.cancelled'));
        return;
      }
    }
    const result = saveLink(scope, ws, target, { ...p, demo_mapping: remote.result === 'demo' });
    markLink(result.link, 'ok', { remote_check: remote.result });
    output(
      { linked: true, link: result.link, same: result.same },
      [t(result.same ? 'platform.link.unchanged' : 'platform.link.saved', { dir: target, project: p.name })],
      t('platform.link.title'),
      'ok',
    );
  }

  // ─── unlink ───────────────────────────────────

  async function unlink(dirArg) {
    const session = readSession();
    if (!session?.user) throw Error(t('platform.error.notLoggedIn'));
    const scope = scopeOf(session);
    const ws = workspace();
    const links = workspaceLinks(scope, ws);
    if (!links.length) {
      notify(t('platform.unlink.none'));
      return;
    }
    let dir = dirArg !== undefined ? normalizeDir(dirArg) : links.length === 1 ? links[0].dir : null;
    if (!dir) {
      if (!tty) throw Error(t('platform.unlink.needDir'));
      dir = await menu(
        t('platform.unlink.pick'),
        links.map((l) => choice(l.dir, `${l.dir} → ${l.project_name}（${l.repo_native_id}）`)),
      );
    }
    const target = links.find((l) => l.dir === dir);
    if (!target) throw Error(t('platform.unlink.notFound', { dir }));
    if (!values.yes) {
      if (!tty) throw Error(t('platform.unlink.needYes'));
      if (!(await confirm(t('platform.unlink.confirm', { dir, project: target.project_name })))) return;
    }
    removeLink(scope, ws, dir);
    // 解除后仍可登录，不删除原有规则或已安装的检查
    output({ unlinked: true, dir }, [t('platform.unlink.done', { dir })], t('platform.unlink.title'), 'ok');
  }

  // ─── logout / remove ──────────────────────────

  async function signOut() {
    const session = readSession();
    if (!session) {
      notify(t('platform.logout.notLoggedIn'));
      return;
    }
    const scope = session.user ? scopeOf(session) : null;
    const { settings } = current();
    const result = await logout({ settings: settings ?? undefined });
    if (scope) forgetPrivate(scope);
    const lines = [t('platform.logout.local')];
    if (result.remote === 'revoked') lines.push(t('platform.logout.remoteRevoked'));
    else if (result.remote === 'already') lines.push(t('platform.logout.remoteAlready'));
    else lines.push(t('platform.logout.remoteUnknown'));
    lines.push(t('platform.logout.keptSettings'));
    output({ remote: result.remote }, lines, t('platform.logout.title'), result.remote === 'unknown' ? 'warn' : 'ok');
  }

  async function removeConnection() {
    const { source } = current();
    if (source === 'preset') throw Error(t('platform.remove.preset'));
    if (!values.yes) {
      if (!tty) throw Error(t('platform.remove.needYes'));
      if (!(await confirm(t('platform.remove.confirm')))) return;
    }
    if (readSession()) await signOut();
    else clearSession();
    removeSettings();
    notify(t('platform.remove.done'));
  }

  // ─── projects / doctor ────────────────────────

  async function projects() {
    const settings = requireSettings();
    const { data } = await authorized(settings, '/api/v1/projects');
    output(
      data,
      data.items.length
        ? data.items.map((p) =>
            t('platform.projects.row', {
              name: p.name,
              repo: p.repo_native_id,
              grants: p.grants.map((g) => g.path).join(t('cli.common.listSep')),
              access: t('platform.link.preview.access.' + p.access),
            }),
          )
        : [t('platform.link.noProjects')],
      t('platform.projects.title', { org: settings.org.name }),
    );
  }

  // 脱敏诊断：本机状态与远端最近确认时间分开，只含定位信息与耗时，不含令牌、本地路径或项目内容。
  async function doctor() {
    const started = performance.now();
    const s = localStatus();
    const localMs = Math.round(performance.now() - started);
    const report = {
      cli_protocol: 1,
      node: process.version,
      platform: process.platform,
      state: s.state,
      settings: s.settings
        ? {
            source: s.source,
            instance_id: s.settings.instance.id,
            host: new URL(s.settings.instance.url).host,
            environment: s.settings.instance.environment,
            org_id: s.settings.org.id,
            protocol: s.settings.protocol,
          }
        : null,
      settings_error: s.error ? s.error.code ?? 'invalid' : null,
      session: s.session && !s.stale
        ? {
            user_id: s.session.user?.id ?? null,
            org_id: s.session.org?.id ?? null,
            access_level: s.session.access_level,
            storage: s.session.storage,
            credentials_present: hasCredentials(s.session),
            session_expires_at: s.session.session_expires_at,
            remote_verified_at: s.session.verified_at,
          }
        : null,
      secure_store: secureStoreAvailable() ? 'available' : 'unavailable',
      links: s.links.map((l) => ({
        project_id: l.project_id,
        repo_native_id: l.repo_native_id,
        dir: l.dir,
        state: l.state,
        verified_at: l.verified_at,
      })),
      isolated_links: s.session?.user ? isolatedLinks(scopeOf(s.session), s.workspace).length : 0,
      timing: { local_ms: localMs, network_ms: null },
      network: null,
    };
    if (s.settings) {
      const netStart = performance.now();
      try {
        const meta = await checkCompatibility(s.settings);
        report.network = { reachable: true, protocol: meta.protocol };
      } catch (error) {
        report.network = {
          reachable: !(error instanceof PlatformError && error.kind === 'offline'),
          error: error instanceof SettingsError ? error.code : (error.code ?? error.kind ?? 'error'),
          request_id: error.requestId ?? null,
        };
      }
      report.timing.network_ms = Math.round(performance.now() - netStart);
    }
    if (json) return console.log(JSON.stringify(report, null, 2));
    panel(t('platform.doctor.title'), [
      t('platform.state.' + report.state),
      t('platform.doctor.secureStore.' + report.secure_store),
      ...(report.settings
        ? [
            t('platform.doctor.target', { host: report.settings.host, env: report.settings.environment, org: report.settings.org_id }),
          ]
        : []),
      ...(report.session
        ? [
            t('platform.doctor.session', {
              user: report.session.user_id ?? '—',
              storage: report.session.storage,
              present: report.session.credentials_present ? t('platform.common.yes') : t('platform.common.no'),
            }),
            t('platform.status.verified', { at: time(report.session.remote_verified_at) }),
          ]
        : []),
      t('platform.doctor.links', { count: report.links.length, isolated: report.isolated_links }),
      report.network
        ? report.network.reachable && !report.network.error
          ? t('platform.doctor.networkOk', { ms: report.timing.network_ms })
          : t('platform.doctor.networkFail', {
              error: report.network.error ?? '',
              id: report.network.request_id ?? '—',
              ms: report.timing.network_ms,
            })
        : t('platform.doctor.networkSkipped'),
      t('platform.status.localTiming', { ms: report.timing.local_ms }),
    ]);
  }

  // 投稿与市场共用：在线核对身份，断网时明确停止。
  async function requireOnline() {
    const settings = requireSettings();
    const check = await verifyOnline({ quiet: true });
    if (!check.online) throw Error(t('platform.verify.offline'));
    return { settings, session: check.session, scope: scopeOf(check.session) };
  }

  const shared = { root, values, json, output, describeError, requireOnline, workspaceLinksNow: workspaceLinks, workspace };

  async function submitCommands() {
    const { createSubmit } = await import('./submit.js');
    return createSubmit(shared);
  }

  async function market(sub, args) {
    const { createMarket } = await import('./market.js');
    return createMarket(shared)(sub, args);
  }
  run.market = market;

  async function run(sub, args) {
    if (!sub || sub === 'status') return status();
    if (sub === 'import') return importSettings(args[0]);
    if (sub === 'login') return signIn();
    if (sub === 'verify') return verifyOnline();
    if (sub === 'projects') return projects();
    if (sub === 'link') return link(args[0], args[1]);
    if (sub === 'unlink') return unlink(args[0]);
    if (sub === 'logout') return signOut();
    if (sub === 'remove') return removeConnection();
    if (sub === 'doctor') return doctor();
    if (sub === 'submit') return (await submitCommands()).submit(args[0]);
    if (sub === 'submissions') return (await submitCommands()).submissions(args[0]);
    if (sub === 'withdraw') return (await submitCommands()).withdraw(args[0]);
    throw Error(t('cli.main.unknownCommand', { command: ['platform', sub, ...args].join(' ') }));
  }
  return run;
}
