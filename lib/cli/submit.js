// 规则投稿与回执：aipart platform submit / submissions / withdraw。
// - 从项目档案按稳定编号选一条规则，作者逐项核对后提交；草稿只留在个人目录。
// - 可选用自己的模型整理文字，先说明会发给哪个服务、发送哪些字段；不向 Platform 传模型凭据。
// - 发送前本机脱敏、跑样例、计算摘要；预检只发最少匹配信息；正式发送单独确认。
// - 请求已发出却没收到结果时保留原请求标识，下次先按标识找回回执，不重复投稿。
import { homedir } from 'node:os';
import { apiReply, hasCredential, isApiClient } from '../ai/api-client.js';
import { credentialSession } from '../auth/credential-session.js';
import { read } from '../project/files.js';
import { rules, snapshot } from '../project/rules.js';
import { PlatformError } from '../platform/client.js';
import { readJson, writeJson } from '../platform/files.js';
import { within } from '../platform/links.js';
import { authorized } from '../platform/session.js';
import {
  CATEGORIES,
  contentSha256,
  draftFrom,
  findRecord,
  localProblems,
  pendingRecord,
  saveRecord,
  scanContent,
  scopeRecords,
  verifySamples,
} from '../platform/submission.js';
import { t } from '../i18n/index.js';
import { confirm, menu, notify, panel, progress, question, tty } from '../ui/index.js';
import { modelFile } from './connect.js';
import { choice } from './prompts.js';

const TERMINAL = ['published', 'withdrawn', 'failed'];
const draftsFile = 'drafts.json';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const time = (v) => (v ? new Date(v).toLocaleString() : '—');
const list = (v) => (Array.isArray(v) && v.length ? v.join(t('cli.common.listSep')) : '—');

function loadDraft(scope, workspace, id) {
  const key = [scope.instance_id, scope.org_id, scope.user_id, workspace, id].join('#');
  return { key, saved: readJson(draftsFile)?.items?.[key]?.draft ?? null };
}

function storeDraft(key, draft) {
  const data = readJson(draftsFile) ?? { version: 1, items: {} };
  data.items ??= {};
  data.items[key] = { draft, saved_at: new Date().toISOString() };
  writeJson(draftsFile, data);
}

export function createSubmit({ root, values, json, output, describeError, requireOnline, workspaceLinksNow, workspace }) {
  // ─── 选择规则与来源目录 ───────────────────────

  async function pickRule(id, recordOf) {
    let items;
    try {
      items = rules(root);
    } catch {
      throw Error(t('submit.notInitialized'));
    }
    if (!items.length) throw Error(t('submit.noRules'));
    if (id) {
      const found = items.find((r) => r.id === id || String(r.no) === id);
      if (!found) throw Error(t('submit.unknownRule', { id }));
      return found;
    }
    if (!tty) throw Error(t('submit.needRule'));
    const picked = await menu(
      t('submit.pickRule'),
      items.map((r) =>
        choice(
          r.id,
          `${r.no}. ${r.title}`,
          t('submit.ruleRow', {
            id: r.id,
            scope: r.scope,
            status: t('cli.status.' + r.status),
            market: recordOf(r.id)?.entry_id ?? t('submit.notInMarket'),
          }),
        ),
      ),
    );
    return items.find((r) => r.id === picked);
  }

  async function pickSource(links, rule) {
    const fits = links.filter((l) => rule.scope === '.' || within(rule.scope, l.dir) || within(l.dir, rule.scope));
    const pool = fits.length ? fits : links;
    if (pool.length === 1 || !tty) return pool[0];
    const dir = await menu(
      t('submit.pickSource'),
      pool.map((l) => choice(l.dir, `${l.dir} → ${l.project_name}（${l.repo_native_id}）`)),
    );
    return pool.find((l) => l.dir === dir);
  }

  // ─── 草稿编辑 ─────────────────────────────────

  const ask = async (label, current, { optional = false } = {}) => {
    const answer = (await question(t('submit.ask', { label, current: current || '—' }), { optional: true })).trim();
    if (!answer) {
      if (!optional && !current) return ask(label, current, { optional });
      return current;
    }
    return answer === '-' ? '' : answer;
  };

  async function editDraft(draft) {
    draft.category = await menu(
      t('submit.field.category'),
      CATEGORIES.map((c) => choice(c, t('submit.category.' + c))),
      draft.category,
    );
    draft.name = (await ask(t('submit.field.name'), draft.name)).slice(0, 80);
    draft.team = await ask(t('submit.field.team'), draft.team);
    draft.source = await ask(t('submit.field.source'), draft.source);
    const stacks = await ask(t('submit.field.stacks'), draft.stacks.join(','));
    draft.stacks = stacks
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 10);
    draft.constraint = await ask(t('submit.field.constraint'), draft.constraint);
    draft.exceptions = await ask(t('submit.field.exceptions'), draft.exceptions, { optional: true });
    draft.fix = await ask(t('submit.field.fix'), draft.fix);
    draft.compat = await ask(t('submit.field.compat'), draft.compat, { optional: true });
    const suggested = await ask(t('submit.field.template'), draft.suggested_template ?? '', { optional: true });
    draft.suggested_template = suggested || null;
    return draft;
  }

  async function chooseCheck(draft) {
    const mode = await menu(
      t('submit.checkMode'),
      [
        choice('check', t('submit.check.auto'), t('submit.check.autoHint')),
        choice('guidance', t('submit.check.guidance'), t('submit.check.guidanceHint')),
      ],
      draft.check ? 'check' : 'guidance',
    );
    const next = draftFrom(
      { title: draft.name, content: draft.constraint, exceptions: draft.exceptions, stages: draft.stages },
      { checkable: mode === 'check', team: draft.team, source: draft.source, stacks: draft.stacks, category: draft.category },
    );
    return { ...draft, check: next.check, params: next.params, samples: mode === 'check' ? draft.samples : [], stages: next.stages };
  }

  // 可选：用户自己的模型整理文字。只发送标题、约束与例外；模型凭据留在本机。
  async function polishWithModel(draft) {
    const local = JSON.parse(read(root, '@local/settings.json') ?? '{}');
    let ai = null;
    try {
      ai = snapshot(root).ai;
    } catch {}
    ai = local.ai ?? ai;
    if (!ai || !isApiClient(ai)) {
      notify(t('submit.model.unavailable'));
      return draft;
    }
    credentialSession(root).restore(ai);
    if (!hasCredential(ai)) {
      notify(t('submit.model.unavailable'));
      return draft;
    }
    panel(t('submit.model.title'), t('submit.model.scope', { ai }));
    if (!(await confirm(t('submit.model.confirm')))) return draft;
    try {
      const model = read(root, modelFile(ai)) ?? undefined;
      const { text } = await progress(t('submit.model.progress'), () =>
        apiReply(ai, model, [
          { role: 'system', content: t('submit.model.system') },
          {
            role: 'user',
            content: JSON.stringify({ name: draft.name, constraint: draft.constraint, exceptions: draft.exceptions }),
          },
        ]),
      );
      const out = JSON.parse(text);
      const pick = (k) => (typeof out[k] === 'string' && out[k].trim() ? out[k].trim() : draft[k]);
      const next = { ...draft, constraint: pick('constraint'), exceptions: pick('exceptions'), fix: pick('fix') };
      panel(t('submit.model.result'), [
        t('submit.field.constraint') + '：' + next.constraint,
        t('submit.field.exceptions') + '：' + (next.exceptions || '—'),
        t('submit.field.fix') + '：' + (next.fix || '—'),
      ]);
      // 模型结果必须经作者核对
      return (await confirm(t('submit.model.accept'))) ? next : draft;
    } catch (error) {
      notify(t('submit.model.failed', { message: error.message }));
      return draft;
    }
  }

  // ─── 预览 ─────────────────────────────────────

  function previewLines(draft, link, org, base) {
    const stage = (v) => t('cli.level.' + (v === 'off' ? 'off' : v));
    return [
      t('submit.preview.org', { org: org.name, id: org.id }),
      t('submit.preview.visibility'),
      t('submit.preview.source', { project: link.project_name, dir: link.dir }),
      base ? t('submit.preview.base', { id: base.entry_id, revision: base.revision }) : t('submit.preview.new'),
      t('submit.field.name') + '：' + draft.name,
      t('submit.field.category') + '：' + t('submit.category.' + draft.category),
      t('submit.field.team') + '：' + draft.team,
      t('submit.field.source') + '：' + draft.source,
      t('submit.field.stacks') + '：' + list(draft.stacks),
      t('submit.field.constraint') + '：' + draft.constraint,
      t('submit.preview.scope', {
        src: draft.scope.src,
        ext: list(draft.scope.extensions),
        dirs: list(draft.scope.exclude_dirs),
        files: list(draft.scope.exclude_files),
      }),
      t('submit.preview.params', { params: JSON.stringify(draft.params) }),
      t('submit.field.exceptions') + '：' + (draft.exceptions || '—'),
      t('submit.field.fix') + '：' + draft.fix,
      t('submit.preview.stages', { code: stage(draft.stages.code), commit: stage(draft.stages.commit), ci: stage(draft.stages.ci) }),
      draft.check
        ? t('submit.preview.check', { adapter: draft.check.adapter, version: draft.check.adapter_version, engine: draft.check.min_engine })
        : t('submit.preview.guidance'),
      ...draft.samples.map((s) =>
        t('submit.preview.sample', {
          name: s.name,
          expect: t('submit.verdict.' + s.expect),
          actual: t('submit.verdict.' + s.actual),
          mark: s.expect === s.actual ? '✓' : '✗',
        }),
      ),
      t('submit.field.template') + '：' + (draft.suggested_template ?? t('submit.unknownTemplate')),
      t('submit.preview.kept'),
    ];
  }

  // ─── 找回结果待确认的回执 ──────────────────────

  async function reconcile(settings, record) {
    const { data } = await authorized(
      settings,
      '/api/v1/submissions/mine?idempotency_key=' + encodeURIComponent(record.idempotency_key),
    );
    if (!data.found) return null;
    const r = data.receipt;
    saveRecord({ ...record, state: 'submitted', series_id: r.series_id, entry_id: r.entry_id ?? record.entry_id });
    return r;
  }

  function receiptLines(r) {
    return [
      t('submit.receipt.series', { id: r.series_id }),
      t('submit.receipt.status', { status: t('submit.status.' + r.status), round: r.round }),
      t('submit.receipt.entry', { entry: r.entry_id ?? t('submit.receipt.noEntry'), revision: r.published_revision ?? '—' }),
      t('submit.receipt.sha', { sha: r.content_sha256 }),
      t('submit.receipt.next', { next: t('submit.next.' + r.next_action) }),
      ...(r.reason ? [t('submit.receipt.reason', { reason: r.reason })] : []),
      ...(r.fields?.length ? [t('submit.receipt.fields', { fields: list(r.fields) })] : []),
      t('submit.receipt.updated', { at: time(r.updated_at) }),
    ];
  }

  // ─── submit ──────────────────────────────────

  async function submit(ruleId) {
    const { settings, session, scope } = await requireOnline();
    const ws = workspace();
    const recordOf = (id) => findRecord(scope, ws, id);
    const rule = await pickRule(ruleId, recordOf);
    let record = recordOf(rule.id);
    // 已有投稿：读取最新回执。已发布后再提交即为基于该修订的新修订
    if (record?.series_id && record.state === 'submitted') {
      try {
        const { data } = await authorized(settings, '/api/v1/submissions/' + encodeURIComponent(record.series_id));
        const r = data.receipt;
        if (r.status === 'published' && r.entry_id && r.published_revision) {
          record = { ...record, entry_id: r.entry_id, base_revision: r.published_revision };
          saveRecord(record);
        }
      } catch (error) {
        if (!(error instanceof PlatformError) || error.status !== 404) throw error;
      }
    }
    const { key: draftKey, saved } = loadDraft(scope, ws, rule.id);

    // 上次请求已发出但结果未知：先查回执
    if (record?.state === 'pending_result') {
      const found = await progress(t('submit.reconciling'), () => reconcile(settings, record));
      if (found) {
        output({ receipt: found, recovered: true }, receiptLines(found), t('submit.recovered'), 'ok');
        return;
      }
      notify(t('submit.notReceived'));
    }

    const links = workspaceLinksNow(scope, ws).filter((l) => l.state === 'ok');
    if (!links.length) {
      // 未关联：只保存本地草稿，引导关联来源项目
      if (!saved) storeDraft(draftKey, draftFrom(rule, { checkable: false }));
      output({ submitted: false, reason: 'not_linked' }, [t('submit.draftSaved'), t('submit.needLink')], t('submit.title'), 'warn');
      return;
    }
    const link = await pickSource(links, rule);
    let draft = saved ?? draftFrom(rule, { checkable: false });

    if (tty && !values.yes) {
      const how = await menu(t('submit.how'), [
        choice('manual', t('submit.manual')),
        choice('model', t('submit.model.option'), t('submit.model.optionHint')),
      ]);
      draft = await editDraft(draft);
      if (how === 'model') draft = await polishWithModel(draft);
      draft = await chooseCheck(draft);
    }

    // 本地验证与脱敏，循环直到作者确认或放弃
    for (;;) {
      const verified = verifySamples(draft);
      if (!verified.ok) notify(t('submit.samplesFailed'));
      const leaks = scanContent(draft, [ws, homedir()]);
      const problems = localProblems(draft);
      storeDraft(draftKey, draft);
      const base = record?.entry_id ? { entry_id: record.entry_id, revision: record.base_revision ?? null } : null;
      panel(t('submit.previewTitle'), previewLines(draft, link, session.org, base?.revision ? base : null));
      if (leaks.length)
        panel(
          t('submit.leaksTitle'),
          leaks.map((l) => t('submit.leak', { location: l.location, reason: t('submit.leakReason.' + l.reason) })),
          'error',
        );
      if (problems.length)
        panel(
          t('submit.problemsTitle'),
          problems.map((p) => t('submit.problem', { location: p.location, reason: t('submit.problemReason.' + p.reason) })),
          'warn',
        );
      const blocked = leaks.length > 0 || problems.length > 0 || !verified.ok;
      if (!tty || values.yes) {
        if (blocked) throw Error(t('submit.blocked'));
        break;
      }
      const next = await menu(t('cli.common.next'), [
        ...(blocked ? [] : [choice('precheck', t('submit.toPrecheck'))]),
        choice('edit', t('submit.edit')),
        choice('check', t('submit.changeCheck')),
        choice('local', t('submit.keepLocal')),
      ]);
      if (next === 'local') {
        output({ submitted: false, reason: 'kept_local' }, [t('submit.draftSaved')], t('submit.title'));
        return;
      }
      if (next === 'edit') draft = await editDraft(draft);
      else if (next === 'check') draft = await chooseCheck(draft);
      else break;
    }

    // 预检：先说明发送范围
    const sha = contentSha256(draft);
    let base = record?.entry_id && record?.base_revision ? { entry_id: record.entry_id, revision: record.base_revision } : null;
    if (tty && !values.yes) {
      panel(t('submit.precheck.title'), t('submit.precheck.scope'));
      if (!(await confirm(t('submit.precheck.confirm')))) {
        output({ submitted: false, reason: 'kept_local' }, [t('submit.draftSaved')], t('submit.title'));
        return;
      }
    }
    const pre = async () =>
      (
        await authorized(settings, '/api/v1/submissions/precheck', {
          method: 'POST',
          body: {
            project_id: link.project_id,
            dir: link.dir,
            local_key: rule.id,
            name: draft.name,
            category: draft.category,
            stacks: draft.stacks,
            adapter: draft.check?.adapter ?? null,
            adapter_version: draft.check?.adapter_version ?? null,
            content_sha256: sha,
            base_entry_id: base?.entry_id ?? null,
            base_revision: base?.revision ?? null,
          },
        })
      ).data;
    let check = await progress(t('submit.precheck.progress'), pre);

    if (check.similar.length) {
      panel(
        t('submit.similar.title'),
        check.similar.map((c) =>
          t('submit.similar.row', { id: c.entry_id, name: c.name, revision: c.current_revision, reasons: list(c.reasons) }),
        ),
      );
      if (tty && !values.yes && !base) {
        const pick = await menu(t('submit.similar.choose'), [
          choice('new', t('submit.similar.new')),
          ...check.similar
            .filter((c) => c.can_revise)
            .map((c) => choice('revise:' + c.entry_id, t('submit.similar.revise', { id: c.entry_id, revision: c.current_revision }))),
          choice('drop', t('submit.similar.drop')),
        ]);
        if (pick === 'drop') {
          output({ submitted: false, reason: 'use_existing' }, [t('submit.similar.dropped')], t('submit.title'));
          return;
        }
        if (pick.startsWith('revise:')) {
          const c = check.similar.find((x) => 'revise:' + x.entry_id === pick);
          base = { entry_id: c.entry_id, revision: c.current_revision };
          check = await progress(t('submit.precheck.progress'), pre);
        }
      }
    }
    if (check.base?.advanced)
      notify(t('submit.baseAdvanced', { selected: check.base.selected ?? '—', latest: check.base.latest }));
    if (!check.ok) {
      output(
        { submitted: false, precheck: check },
        check.issues.map((i) => t('submit.problem', { location: i.field, reason: i.reason })),
        t('submit.precheck.failed'),
        'error',
      );
      return;
    }

    // 正式发送：独立确认；仅指导需确认降级
    const guidance = !draft.check;
    if (!values.yes) {
      if (!tty) throw Error(t('submit.needYes'));
      if (guidance && !(await confirm(t('submit.confirmGuidance')))) return;
      if (!(await confirm(t('submit.confirm', { org: session.org.name })))) {
        output({ submitted: false, reason: 'kept_local' }, [t('submit.draftSaved')], t('submit.title'));
        return;
      }
    }
    const pending = pendingRecord(scope, ws, rule.id, sha, record);
    pending.base_revision = base?.revision ?? null;
    if (base) pending.entry_id = base.entry_id;
    saveRecord(pending);
    let res;
    try {
      res = await progress(t('submit.sending'), () =>
        authorized(settings, '/api/v1/submissions', {
          method: 'POST',
          headers: { 'Idempotency-Key': pending.idempotency_key },
          body: {
            local_key: rule.id,
            project_id: link.project_id,
            dir: link.dir,
            content: draft,
            content_sha256: sha,
            base_entry_id: base?.entry_id ?? null,
            base_revision: base?.revision ?? null,
            confirm_guidance_only: guidance,
            client_name: 'aipart-cli',
          },
        }),
      );
    } catch (error) {
      if (error instanceof PlatformError && error.kind === 'offline') {
        // 结果未知：保留原请求标识，下次先查回执
        output({ submitted: null, state: 'pending_result' }, [t('submit.pendingResult')], t('submit.title'), 'warn');
        return;
      }
      // 平台明确拒绝：本次请求标识作废
      saveRecord({ ...pending, state: 'rejected' });
      const problems = error.body?.detail?.problems ?? [];
      throw Error(
        [describeError(error), ...problems.map((p) => t('submit.problem', { location: p.location, reason: p.reason }))].join('\n'),
      );
    }
    const receipt = res.data.receipt;
    saveRecord({ ...pending, state: 'submitted', series_id: receipt.series_id, entry_id: receipt.entry_id ?? pending.entry_id });
    output(
      { receipt, replay: res.data.replay },
      [...receiptLines(receipt), t('submit.afterSubmit')],
      res.data.replay ? t('submit.replayed') : t('submit.submitted'),
      'ok',
    );
  }

  // ─── submissions ──────────────────────────────

  async function submissions(seriesId) {
    const { settings, session, scope } = await requireOnline();
    if (!seriesId) {
      const status = values.status;
      const { data } = await authorized(
        settings,
        '/api/v1/submissions/mine' + (status ? '?status=' + encodeURIComponent(status) : ''),
      );
      const local = scopeRecords(scope).filter((r) => r.state === 'pending_result');
      const lines = data.items.length
        ? data.items.map((r) =>
            t('submit.list.row', {
              title: r.title,
              status: t('submit.status.' + r.status),
              round: r.round,
              entry: r.entry_id ?? '—',
              at: time(r.updated_at),
              id: r.series_id,
            }),
          )
        : [t('submit.list.empty')];
      if (local.length) lines.push(t('submit.list.pending', { count: local.length }));
      output(data, lines, t('submit.list.title', { org: session.org.name }));
      if (tty && !json && data.items.length && !values.yes) {
        const id = await menu(
          t('submit.list.open'),
          [...data.items.map((r) => choice(r.series_id, r.title, t('submit.status.' + r.status))), choice('', t('cli.common.back'))],
        );
        if (id) return submissions(id);
      }
      return;
    }
    // 详情：活跃时约 2 秒刷新，终态停止；上一请求未结束不叠加
    const show = async () => (await authorized(settings, '/api/v1/submissions/' + encodeURIComponent(seriesId))).data;
    let detail = await show();
    const render = (d) =>
      output(
        d,
        [
          ...receiptLines(d.receipt),
          ...d.timeline.map((e) =>
            t('submit.timeline', {
              kind: t('submit.event.' + e.kind),
              who: e.actor_name ?? 'Platform',
              at: time(e.at),
              reason: e.reason ? '：' + e.reason : '',
            }),
          ),
        ],
        d.receipt.title,
        d.receipt.status === 'returned' ? 'warn' : undefined,
      );
    render(detail);
    if (values.watch) {
      let last = detail.receipt.updated_at;
      while (!TERMINAL.includes(detail.receipt.status)) {
        await sleep(2000);
        try {
          detail = await show();
        } catch (error) {
          if (error instanceof PlatformError && error.kind === 'offline') {
            notify(t('submit.watchOffline'));
            await sleep(15000);
            continue;
          }
          throw error;
        }
        if (detail.receipt.updated_at !== last) {
          last = detail.receipt.updated_at;
          render(detail);
        }
      }
      return;
    }
    if (tty && !json && !values.yes && ['pending', 'returned', 'trial'].includes(detail.receipt.status)) {
      const next = await menu(t('cli.common.next'), [
        choice('back', t('cli.common.back')),
        choice('withdraw', t('submit.withdraw.action')),
      ]);
      if (next === 'withdraw') return withdraw(seriesId);
    }
  }

  async function withdraw(seriesId) {
    if (!seriesId) throw Error(t('submit.withdraw.needId'));
    const { settings } = await requireOnline();
    let reason = values.reason ?? '';
    if (!values.yes) {
      if (!tty) throw Error(t('submit.needYes'));
      reason = (await question(t('submit.withdraw.reason'), { optional: true })).trim();
      if (!(await confirm(t('submit.withdraw.confirm')))) return;
    }
    const { data } = await authorized(settings, '/api/v1/submissions/' + encodeURIComponent(seriesId) + '/withdraw', {
      method: 'POST',
      body: { reason: reason || null },
    });
    output(data, [t('submit.withdraw.done')], t('submit.withdraw.title'), 'ok');
  }

  return { submit, submissions, withdraw };
}
