// Market 入口：aipart market [search|show|diff|install|init|revert|locate]。
// - 终端可独立检索，也可接收 Web 复制的定位信息；定位信息不能改变连接地址或提升权限。
// - 每次获取都由平台按本人身份实时复查，制品按摘要核验；任何跳转都不直接触发本地写入。
// - 断网时说明无法核对最新状态并停止新获取；已安装并锁定的本地检查仍可运行。
import fs from 'node:fs';
import path from 'node:path';
import { PlatformError } from '../platform/client.js';
import {
  fetchRule,
  fetchTemplate,
  MarketError,
  parseLocator,
  ruleDetail,
  ruleDiff,
  search,
  templateDetail,
} from '../platform/market.js';
import { analyze, apply, lockEntry, plan, readLock, revert, runChecks } from '../platform/install.js';
import { normalizeDir, relativeFrom, repoRoot, within } from '../platform/links.js';
import { createPlan, generate, loadTemplate, MODES, ScaffoldError } from '../vendor/scaffold/index.mjs';
import { t } from '../i18n/index.js';
import { confirm, menu, notify, panel, progress, question, tty } from '../ui/index.js';
import { choice } from './prompts.js';

const list = (v) => (Array.isArray(v) && v.length ? v.join(t('cli.common.listSep')) : '—');
const revLabel = (type, r) => (type === 'rule' ? t('market.revision', { revision: r }) : r);

export function createMarket({ values, json, output, describeError, requireOnline, workspaceLinksNow }) {
  const describe = (error) => {
    if (error instanceof MarketError) {
      const p = { ...error.params };
      if (Array.isArray(p.fields)) p.fields = list(p.fields);
      return t('market.error.' + error.code, p);
    }
    if (error instanceof ScaffoldError)
      return [error.message, ...(error.problems ?? []).map((p) => `  ${p.location}：${p.reason}`)].join('\n');
    if (error instanceof PlatformError && error.code === 'WITHDRAWN') {
      const d = error.body?.detail ?? {};
      return [describeError(error), d.reason ? t('market.withdrawnReason', { reason: d.reason }) : '', d.replacement ? t('market.replacement', { revision: d.replacement }) : '']
        .filter(Boolean)
        .join('\n');
    }
    return describeError(error);
  };

  // 在线核对；断网时停止新获取。
  async function online() {
    try {
      return await requireOnline();
    } catch (error) {
      throw Error(error.message + '\n' + t('market.offlineHint'));
    }
  }

  // ─── 检索 ─────────────────────────────────────

  async function find(q) {
    const { settings, session } = await online();
    let cursor = null;
    const rows = [];
    for (;;) {
      const page = await progress(t('market.searching'), () =>
        search(settings, { q, type: values.type, category: values.category, stack: values.stack, primary: values.primary, cursor }),
      );
      rows.push(...page.items);
      if (!tty || json || !page.next_cursor || values.yes) {
        const lines =
          page.org_total === 0
            ? [t('market.emptyOrg')]
            : rows.length === 0
              ? [t('market.noMatch')]
              : rows.map((c) =>
                  t('market.row', {
                    id: c.entry_id,
                    name: c.name,
                    type: t('market.type.' + c.asset_type),
                    revision: revLabel(c.asset_type, c.current_revision),
                    check: c.asset_type === 'rule' ? t(c.checkable ? 'market.checkable' : 'market.guidance') : '',
                    stacks: list(c.stacks),
                  }),
                );
        output({ ...page, items: rows }, [t('market.org', { org: session.org.name }), ...lines, t('market.total', { total: page.total })], t('market.title'));
        return;
      }
      const pick = await menu(t('market.pick', { shown: rows.length, total: page.total }), [
        ...rows.map((c) => choice(c.asset_type + ':' + c.entry_id, `${c.entry_id} ${c.name}`, revLabel(c.asset_type, c.current_revision))),
        choice('more', t('market.more')),
        choice('', t('cli.common.back')),
      ]);
      if (pick === 'more') {
        cursor = page.next_cursor;
        continue;
      }
      if (!pick) return;
      const [type, id] = pick.split(':');
      return show(id, undefined, type);
    }
  }

  // ─── 详情 ─────────────────────────────────────

  async function show(id, revision = values.revision, type = values.type) {
    if (!id) throw Error(t('market.needId'));
    const { settings } = await online();
    const kind = type === 'template' ? 'template' : type === 'rule' ? 'rule' : null;
    let d;
    let resolved = kind;
    try {
      d = kind === 'template' ? await templateDetail(settings, id, revision) : await ruleDetail(settings, id, revision);
      resolved = kind ?? 'rule';
    } catch (error) {
      if (kind || !(error instanceof PlatformError) || error.status !== 404 || error.code === 'REVISION_NOT_FOUND') throw Error(describe(error));
      d = await templateDetail(settings, id, revision).catch((e) => {
        throw Error(describe(e));
      });
      resolved = 'template';
    }
    const e = d.entry;
    if (e.status !== 'active' || !d.revision) {
      output(d, [t('market.stopped', { name: e.name }), e.withdrawn_reason ? t('market.withdrawnReason', { reason: e.withdrawn_reason }) : ''].filter(Boolean), e.entry_id, 'warn');
      return d;
    }
    const r = d.revision;
    const lines = [
      t('market.detail.head', { id: e.entry_id, name: e.name, type: t('market.type.' + resolved) }),
      t('market.detail.viewing', { revision: revLabel(resolved, r.revision), current: revLabel(resolved, e.current_revision) }),
      t('market.detail.team', { team: e.maintainer_team, stacks: list(e.stacks) }),
      e.summary,
    ];
    if (resolved === 'rule') {
      lines.push(t(r.guidance_only ? 'market.guidance' : 'market.checkable'));
      lines.push(t('market.detail.primary', { template: e.primary_template ?? t('market.unknown') }));
      if (r.content) {
        const c = r.content;
        lines.push(
          t('market.detail.constraint', { text: c.constraint }),
          t('market.detail.scope', { src: c.scope.src, ext: list(c.scope.extensions) }),
          t('market.detail.params', { params: JSON.stringify(c.params) }),
          t('market.detail.exceptions', { text: c.exceptions || '—' }),
        );
      } else lines.push(t('market.detail.summaryOnly'));
    } else {
      lines.push(
        t('market.detail.toolchain', { toolchain: JSON.stringify(r.toolchain ?? {}) }),
        t('market.detail.defaultRules', { rules: list((r.default_rules ?? []).map((x) => `${x.entry_id}@${x.revision}`)) }),
        t('market.detail.recommended', { rules: list((e.recommended_rules ?? []).map((x) => `${x.entry_id}@${x.revision}`)) }),
        t('market.detail.trial', { status: r.trial?.status ?? '—' }),
      );
    }
    lines.push(
      t('market.detail.revisions', {
        list: list(e.revisions.map((x) => revLabel(resolved, x.revision) + (x.distribution === 'active' ? '' : t('market.stoppedMark')))),
      }),
      t('market.fit'),
    );
    output(d, lines, e.name);
    if (r.revision !== e.current_revision) notify(t('market.newerExists', { current: revLabel(resolved, e.current_revision) }));
    if (tty && !json && !values.yes) {
      const next = await menu(t('cli.common.next'), [
        choice(resolved === 'rule' ? 'install' : 'init', t(resolved === 'rule' ? 'market.action.install' : 'market.action.init')),
        ...(resolved === 'rule' && e.revisions.length > 1 ? [choice('diff', t('market.action.diff'))] : []),
        choice('', t('cli.common.back')),
      ]);
      if (next === 'install') return install(e.entry_id, r.revision);
      if (next === 'init') return init(e.entry_id, r.revision);
      if (next === 'diff') {
        const other = await menu(
          t('market.diffWith'),
          e.revisions.filter((x) => x.revision !== r.revision).map((x) => choice(x.revision, revLabel('rule', x.revision))),
        );
        return diff(e.entry_id, other, r.revision);
      }
    }
    return d;
  }

  async function diff(id, from, to) {
    if (!id || !from || !to) throw Error(t('market.diffUsage'));
    const { settings } = await online();
    const d = await ruleDiff(settings, id, from, to).catch((e) => {
      throw Error(describe(e));
    });
    output(
      d,
      d.changes.length
        ? d.changes.map((c) => t('market.diffRow', { field: c.field, before: JSON.stringify(c.before ?? null), after: JSON.stringify(c.after ?? null) }))
        : [t('market.diffSame')],
      t('market.diffTitle', { id, from, to }),
    );
  }

  // Web 复制的定位信息：核对实例与组织后进入详情。
  async function locate(text) {
    const raw = text ?? (tty ? await question(t('market.askLocator')) : null);
    if (!raw) throw Error(t('market.needLocator'));
    const { settings, session } = await online();
    let loc;
    try {
      loc = parseLocator(raw, settings, session);
    } catch (error) {
      throw Error(describe(error));
    }
    return show(loc.id, loc.revision, loc.type);
  }

  // 版本对照：Web 选定的版本与终端最终确认的版本必须一致；有新修订时让用户明确选择。
  async function confirmRevision(settings, type, id, revision) {
    const d = type === 'rule' ? await ruleDetail(settings, id, revision) : await templateDetail(settings, id, revision);
    if (d.entry.status !== 'active' || !d.revision) throw Error(t('market.stopped', { name: d.entry.name }));
    if (d.revision.distribution !== 'active') throw Error(t('market.revisionStopped', { revision: revLabel(type, d.revision.revision) }));
    let chosen = d.revision.revision;
    if (chosen !== d.entry.current_revision) {
      notify(t('market.newerExists', { current: revLabel(type, d.entry.current_revision) }));
      if (tty && !values.yes) {
        chosen = await menu(t('market.chooseRevision'), [
          choice(chosen, t('market.keepSelected', { revision: revLabel(type, chosen) })),
          choice(d.entry.current_revision, t('market.useCurrent', { revision: revLabel(type, d.entry.current_revision) })),
        ]);
      }
    }
    return { detail: d, revision: chosen };
  }

  // ─── 安装规则到存量工程 ───────────────────────

  async function install(id, revisionArg = values.revision) {
    if (!id) throw Error(t('market.needId'));
    const { settings, session, scope } = await online();
    const ws = repoRoot(process.cwd());
    if (!ws) throw Error(t('market.install.notInRepo'));
    const dirArg = values.dir !== undefined ? normalizeDir(values.dir) : relativeFrom(ws, process.cwd());
    const links = workspaceLinksNow(scope, ws).filter((l) => l.state === 'ok');
    const link = links.find((l) => dirArg && within(dirArg, l.dir)) ?? (links.length === 1 && !dirArg ? links[0] : null);
    const local = Boolean(values.local);
    if (!link && !local) throw Error(t('market.install.needLink'));
    const dir = link ? (dirArg && within(dirArg, link.dir) ? dirArg : link.dir) : dirArg;

    const { detail, revision } = await progress(t('market.checking'), () =>
      confirmRevision(settings, 'rule', id, revisionArg),
    ).catch((e) => {
      throw Error(describe(e));
    });
    const fetched = await progress(t('market.fetching'), () =>
      fetchRule(settings, scope, { id, revision, project_id: link?.project_id ?? null, dir: link ? dir : null }),
    ).catch((e) => {
      throw Error(describe(e));
    });

    const info = analyze(ws, dir);
    const entry = lockEntry(fetched, {
      instance: settings.instance.id,
      org: session.org.id,
      mode: link ? 'project' : 'local_trial',
      project: link ? { project_id: link.project_id, dir } : null,
      base: info.mergedBase,
    });
    // 已有项目覆盖：保留原值；修订不允许时阻止自动替换
    const old = info.lock?.rules.find((r) => r.id === id);
    if (old?.overrides && Object.keys(old.overrides).length) entry.overrides = old.overrides;
    const preview = plan(info, entry);

    const lines = [
      t('market.install.target', { instance: settings.instance.id, org: session.org.name }),
      t('market.install.repo', { dir: dir ?? '.', head: info.head?.slice(0, 12) ?? '—', modified: info.modified, untracked: info.untracked }),
      link ? t('market.install.project', { project: link.project_name }) : t('market.install.localTrial'),
      t('market.install.revision', {
        current: old ? revLabel('rule', old.revision) : t('market.install.none'),
        next: revLabel('rule', revision),
        name: detail.detail?.entry?.name ?? fetched.name,
      }),
      fetched.guidance_only ? t('market.guidance') : t('market.install.stages', { stages: JSON.stringify(fetched.content.stages) }),
      t('market.install.scope', { src: fetched.content.scope.src, ext: list(fetched.content.scope.extensions) }),
      t('market.install.base', { base: info.mergedBase ?? t('market.install.noBase') }),
      ...preview.items.map((i) => t('market.install.item', { action: t('market.install.action.' + i.action), path: i.path, reason: t('market.install.reason.' + i.reason) })),
      ...preview.conflicts.map((c) => t('market.install.conflict', { path: c.path, current: c.current })),
    ];
    if (old && old.revision !== revision) {
      const before = old.params;
      const after = fetched.content.params;
      lines.push(t('market.install.upgrade', { before: JSON.stringify(before), after: JSON.stringify(after) }));
      if (old.overrides && Object.keys(old.overrides).length) lines.push(t('market.install.overrides', { overrides: JSON.stringify(old.overrides) }));
    }
    if (!info.srcExists) lines.push(t('market.install.noSrc'));
    panel(t('market.install.previewTitle'), lines, preview.conflicts.length ? 'warn' : undefined);

    if (preview.same) {
      const r = runChecks(info.abs, entry, { base: info.mergedBase });
      output({ same: true, checks: r }, [t('market.install.alreadySame'), ...checkLines(r, info)], t('market.install.title'), 'ok');
      return;
    }
    if (preview.conflicts.length) {
      output({ applied: false, reason: 'conflict', preview }, [t('market.install.stoppedConflict')], t('market.install.title'), 'warn');
      return;
    }
    if (!values.yes) {
      if (!tty) throw Error(t('market.install.needYes'));
      const next = await menu(t('cli.common.next'), [
        choice('apply', t('market.install.apply')),
        choice('guide', t('market.install.guideOnly')),
        choice('', t('cli.common.cancel')),
      ]);
      if (next !== 'apply') {
        notify(t('market.install.cancelled'));
        return;
      }
    }
    const result = apply(ws, dir, entry, preview);
    if (!result.ok) {
      const extra = result.restored ? t('market.install.restored', { done: list(result.restored.done), manual: list(result.restored.manual) }) : '';
      throw Error(t('market.install.failed.' + result.reason) + (extra ? '\n' + extra : ''));
    }
    const checks = runChecks(info.abs, entry, { base: info.mergedBase });
    output(
      { applied: true, written: result.written, checks },
      [t('market.install.written', { files: list(result.written) }), ...checkLines(checks, info), t('market.install.revertHint', { id })],
      t('market.install.title'),
      checks.workspace && !checks.workspace.ok ? 'warn' : 'ok',
    );
  }

  // 分别报告安装、样例、工作区与 CI 接入状态。
  function checkLines(r, info) {
    if (r.installed === 'guidance') return [t('market.check.guidance')];
    const w = r.workspace;
    const lines = [
      t('market.check.installed.' + r.installed),
      t(r.samples.ok ? 'market.check.samplesOk' : 'market.check.samplesFail'),
      t('market.check.mode.' + w.mode, { base: w.base?.ref ?? '' }),
      t('market.check.summary', { ...w.summary }),
      ...w.files
        .filter((f) => f.status !== 'pass')
        .slice(0, 30)
        .map((f) =>
          t('market.check.file', {
            path: f.path,
            lines: f.lines ?? '—',
            allowed: f.allowed ?? '—',
            baseline: f.baseline ?? '—',
            status: t('market.check.status.' + f.status),
          }),
        ),
      w.verified ? t(w.ok ? 'market.check.ok' : 'market.check.blocked') : t('market.check.unverified'),
      t('market.check.ci'),
    ];
    if (!info.package) lines.push(t('market.check.noEntry'));
    return lines;
  }

  function revertInstall(id) {
    if (!id) throw Error(t('market.needId'));
    const ws = repoRoot(process.cwd());
    if (!ws) throw Error(t('market.install.notInRepo'));
    const dir = values.dir !== undefined ? normalizeDir(values.dir) : relativeFrom(ws, process.cwd());
    const abs = dir ? path.join(ws, ...dir.split('/')) : ws;
    const r = revert(abs, id);
    if (!r) {
      notify(t('market.revert.none'));
      return;
    }
    output(r, [t('market.revert.done', { files: list(r.done) }), ...(r.manual.length ? [t('market.revert.manual', { files: list(r.manual) })] : [])], t('market.revert.title'), r.manual.length ? 'warn' : 'ok');
  }

  // 本地已锁定的检查：断网也能运行。
  function checkLocked() {
    const ws = repoRoot(process.cwd()) ?? process.cwd();
    const dir = relativeFrom(ws, process.cwd());
    const abs = dir ? path.join(ws, ...dir.split('/')) : ws;
    const lock = readLock(abs);
    if (!lock) throw Error(t('market.check.noLock'));
    const info = analyze(ws, dir);
    for (const entry of lock.rules) {
      const r = runChecks(abs, entry, { base: info.mergedBase });
      output({ id: entry.id, revision: entry.revision, checks: r }, checkLines(r, info), `${entry.id} · ${revLabel('rule', entry.revision)}`, r.workspace && !r.workspace.ok ? 'warn' : 'ok');
      if (r.workspace && !r.workspace.ok) process.exitCode = 1;
    }
  }

  // ─── 选择模板初始化新工程 ─────────────────────

  async function init(id, revisionArg = values.revision) {
    if (!id) throw Error(t('market.needId'));
    const { settings, scope } = await online();
    const { detail, revision } = await progress(t('market.checking'), () => confirmRevision(settings, 'template', id, revisionArg)).catch(
      (e) => {
        throw Error(describe(e));
      },
    );
    const fetched = await progress(t('market.fetching'), () => fetchTemplate(settings, scope, { id, revision })).catch((e) => {
      throw Error(describe(e));
    });
    // 核验平台发布的摘要与配套版本，不只相信包内自述
    let template;
    try {
      template = await loadTemplate(fetched.files.archive.local, fetched.files.record.local);
    } catch (error) {
      throw Error(describe(error));
    }
    if (template.digest.archiveSha256 !== fetched.archive.sha256 || template.manifest.version !== revision || template.manifest.id !== id)
      throw Error(t('market.error.digestMismatch', { file: 'archive' }));

    const ask = async (label, fallback) => values[fallback.key] ?? (tty ? (await question(label)).trim() : null);
    const displayName = await ask(t('market.init.displayName'), { key: 'name' });
    const dirName = await ask(t('market.init.dirName'), { key: 'target' });
    const packageName = await ask(t('market.init.packageName'), { key: 'package' });
    if (!displayName || !dirName || !packageName) throw Error(t('market.init.needInputs'));
    let mode = values.verify ? 'verify' : 'files';
    if (tty && !values.yes && !values.verify)
      mode = await menu(t('market.init.mode'), [
        choice('files', MODES.files, t('market.init.filesHint')),
        choice('verify', MODES.verify, t('market.init.verifyHint')),
      ], 'files');

    let prepared;
    try {
      prepared = await createPlan(template, { displayName, dirName, packageName, parentDir: process.cwd(), mode });
    } catch (error) {
      throw Error(describe(error));
    }
    const p = prepared.plan;
    const recommended = detail.entry.recommended_rules ?? [];
    panel(t('market.init.previewTitle'), [
      t('market.init.template', { name: p.template.name, version: p.template.version, sha: p.template.archiveSha256.slice(0, 12) }),
      t('market.init.target', { path: p.target.path }),
      t('market.init.names', { display: p.params.displayName, dir: p.params.dirName, pkg: p.params.packageName }),
      t('market.init.files', { files: p.fileCount, dirs: p.dirCount }),
      ...p.changes.map((c) => t('market.init.change', { file: c.file, location: c.location, before: c.before, after: c.after })),
      t('market.init.defaultRules', { rules: list(p.rules) }),
      t('market.init.recommended', { rules: list(recommended.map((r) => `${r.entry_id}@${r.revision}`)) }),
      p.steps.length
        ? t('market.init.steps', { steps: p.steps.map((s) => `${s.label}（${s.command}${s.network ? t('market.init.network') : ''}）`).join('；') })
        : t('market.init.noSteps'),
      t('market.init.dependency', { source: JSON.stringify(template.manifest.dependencySource ?? {}) }),
      t('market.init.boundary'),
    ]);
    if (!values.yes) {
      if (!tty) throw Error(t('market.init.needYes'));
      if (!(await confirm(t('market.init.confirm')))) {
        notify(t('market.init.cancelled'));
        return;
      }
    }
    const controller = new AbortController();
    const onSigint = () => controller.abort();
    process.once('SIGINT', onSigint);
    let result;
    try {
      result = await generate(prepared, {
        confirmedFingerprint: p.fingerprint,
        signal: controller.signal,
        onEvent: (e) => {
          if (e.type === 'step-start' && !json) notify(t('market.init.stepStart', { label: e.label }));
        },
      });
    } catch (error) {
      throw Error(describe(error));
    } finally {
      process.removeListener('SIGINT', onSigint);
    }
    if (result.ok) {
      fs.writeFileSync(
        path.join(result.path, '.aipart-template.json'),
        JSON.stringify(
          { schema: 'aipart.template-origin/v1', instance_id: settings.instance.id, org_id: scope.org_id, id, version: revision, archive_sha256: fetched.archive.sha256, params: p.params, mode, generated_at: new Date().toISOString() },
          null,
          2,
        ) + '\n',
      );
    }
    output(
      result,
      [
        ...result.steps.map((s) => t('market.init.result', { label: s.label, status: t('market.init.status.' + s.status), reason: s.reason ? '：' + s.reason : '' })),
        t('market.init.notPushed'),
        result.ok ? t('market.init.delivered', { path: result.path }) : t('market.init.notDelivered'),
        ...(result.cleanup?.leftover ? [t('market.init.leftover', { path: result.cleanup.leftover })] : []),
        ...(result.ok && recommended.length ? [t('market.init.nextRules')] : []),
      ],
      t('market.init.title'),
      result.ok ? 'ok' : 'error',
    );
    if (!result.ok) process.exitCode = 1;
  }

  return async function run(sub, args) {
    if (!sub || sub === 'search') return find(args.join(' ') || values.q);
    if (sub === 'show') return show(args[0]);
    if (sub === 'diff') return diff(args[0], args[1], args[2]);
    if (sub === 'locate') return locate(args.join(' ') || undefined);
    if (sub === 'install') return install(args[0]);
    if (sub === 'revert') return revertInstall(args[0]);
    if (sub === 'check') return checkLocked();
    if (sub === 'init') return init(args[0]);
    throw Error(t('cli.main.unknownCommand', { command: ['market', sub, ...args].join(' ') }));
  };
}
