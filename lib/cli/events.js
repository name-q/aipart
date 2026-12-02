// 把 AI 任务的事件转成时间线上的一行。
import { notify, phase } from '../ui/index.js';
import { t } from '../i18n/index.js';

const toolVerbs = {
  list_files: 'list',
  read_file: 'read',
  search: 'search',
  Read: 'read',
  Glob: 'find',
  Grep: 'search',
  LS: 'list',
  WebFetch: 'fetch',
  WebSearch: 'webSearch',
  TodoWrite: 'plan',
  Task: 'subtask',
};
const writeTools = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const commandTools = new Set(['Bash', 'BashOutput']);

export function printEvent(event) {
  if (event.type === 'phase')
    phase({
      index: event.index,
      total: event.total,
      label: event.label,
      skipped: Boolean(event.skipped),
    });
  if (event.type === 'tool') {
    const target = String(event.path ?? event.query ?? '').slice(0, 160);
    const verb = toolVerbs[event.name]
      ? t('cli.events.verb.' + toolVerbs[event.name])
      : event.name;
    if (writeTools.has(event.name)) notify('  ◆ ' + t('cli.action.write', { target }), 'write');
    else if (commandTools.has(event.name))
      notify('  ◆ ' + t('cli.action.run', { target }), 'command');
    else notify('  ◇ ' + t('cli.events.tool', { verb, target }), 'tool');
  }
  if (event.type === 'write')
    notify('  ◆ ' + t('cli.action.write', { target: event.path }), 'write');
  if (event.type === 'command')
    notify('  ◆ ' + t('cli.action.run', { target: event.command }), 'command');
  if (event.type === 'done' && event.lines.length)
    for (const line of event.lines) notify('  ✓ ' + line, 'done');
  if (event.type === 'retry')
    notify('  ↺ ' + t('cli.events.retry', { reason: event.reason }), 'retry');
}
