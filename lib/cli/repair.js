import { stripVTControlCharacters } from 'node:util';
import { t } from '../i18n/index.js';
import { createRepairSync, listRepairs, repairDetail } from '../platform/repair.js';
import { inspectWorkspace } from '../task/repair.js';
import { clear, confirm, menu, panel, progress } from '../ui/index.js';
import { describeError } from './platform.js';
import { choice, stopped } from './prompts.js';

const clean = (s) => stripVTControlCharacters(String(s ?? '')).replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, ' ');

function message(error) {
  if (error.status === 401 || ['notLoggedIn', 'memoryLost'].includes(error.code)) return t('repair.login');
  if (error.status === 403) return t('repair.forbidden');
  return clean(describeError(error)) + (error.status ? ` (HTTP ${error.status})` : '');
}

export function repairSync({ background = false } = {}) {
  return createRepairSync((error) => {
    if (background) console.error(`${t('repair.sync')}: ${message(error)}`);
    else panel(t('repair.sync'), [message(error)], 'warn');
  });
}

export async function syncAfterLogin() {
  const sync = repairSync({ background: true });
  try {
    await sync.start();
  } finally {
    sync.stop();
  }
}

const row = (run) => clean(t('repair.row', {
  repo: run.repo_name, branch: run.branch, time: new Date(run.created_at).toLocaleString(), count: run.finding_count,
}));

async function showDetail(run) {
  let index = 0;
  for (;;) {
    const item = run.findings[index];
    clear();
    panel(t('repair.detail'), [
      row(run), clean(run.summary),
      `${index + 1}/${run.findings.length}  ${clean(item.rule_title)} · ${clean(item.path)}${item.line ? ':' + clean(item.line) : ''}`,
      t('repair.evidence', { value: clean(item.evidence) }),
      t('repair.reason', { value: clean(item.reason) }),
      t('repair.suggestion', { value: clean(item.suggestion) }),
    ]);
    const action = await menu(t('repair.ask'), [
      ...(index + 1 < run.findings.length ? [choice('next', t('repair.next'))] : []),
      ...(index > 0 ? [choice('previous', t('repair.previous'))] : []),
      choice('back', t('cli.common.back')),
      choice('fix', t('repair.fix')),
    ]);
    if (action === 'next') index++;
    else if (action === 'previous') index--;
    else return action === 'fix';
  }
}

async function checkWorkspace(root, run) {
  const info = inspectWorkspace(root, run);
  panel(t('repair.workspace'), [
    clean(root),
    t('repair.target', { repo: clean(info.expected || run.repo_name), branch: clean(run.branch), sha: clean(run.commit_sha || '?') }),
    t('repair.local', { repo: clean(info.remotes.join(', ') || '?'), branch: clean(info.branch || '?'), sha: clean(info.head || '?') }),
    ...(info.changed ? [t('repair.changed')] : []),
    ...(info.missing.length ? [t('repair.missing', { paths: clean(info.missing.join(', ')) })] : []),
  ], info.matched ? undefined : 'warn');
  return info.matched || confirm(t('repair.mismatch', { root: clean(root) }));
}

export async function openRepairs({ root, execute, sync, standalone = false }) {
  const finish = async (title, lines, tone) => {
    panel(title, lines, tone);
    if (standalone) await menu(t('cli.common.next'), [choice('quit', t('cli.dash.quit'))]);
  };
  try {
    for (;;) {
      const { items, owner } = await progress(t('repair.loading'), listRepairs);
      if (!items.length) return finish(t('repair.title'), [t('repair.empty')]);
      const id = await menu(t('repair.title'), [
        ...items.map((run) => choice(run.id, row(run), clean(run.summary))),
        choice('', t('cli.common.back')),
      ]);
      if (!id) return;
      const run = await progress(t('repair.loading'), () => repairDetail(owner, id));
      if (!run) {
        panel(t('repair.title'), [t('repair.gone')], 'warn');
        continue;
      }
      if (!(await showDetail(run))) continue;
      if (!(await checkWorkspace(root, run))) return;
      if (!(await execute('repair', run))) return;
      for (;;) {
        const action = await menu(t('repair.after', { repo: clean(run.repo_name), branch: clean(run.branch) }), [
          choice('review', t('repair.review')),
          choice('complete', t('repair.complete'), t('repair.whole')),
          choice('exit', t('repair.exit')),
        ]);
        if (action === 'review') {
          await execute('repair-review', run);
          continue;
        }
        if (action !== 'complete') return;
        const sent = await progress(t('repair.sync'), () => sync.complete(owner, id));
        return finish(t(sent ? 'repair.sent' : 'repair.pending'), [row(run)], sent ? 'ok' : 'warn');
      }
    }
  } catch (error) {
    if (stopped(error)) throw error;
    throw Error(message(error));
  }
}
