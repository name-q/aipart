// 把 AI 任务的事件转成时间线上的一行。
import { notify, phase, working } from '../ui/index.js';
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

// 同一时刻可能有好几个工具在跑，界面只显示最近开始、还没结束的那一个。
const active = [];

export function printEvent(event) {
  if (event.type === 'running') {
    active.push(event);
    working({ id: event.id, name: event.name, path: String(event.path ?? '') });
    return;
  }
  if (event.type === 'finished') {
    const at = active.findIndex((item) => item.id === event.id);
    if (at >= 0) active.splice(at, 1);
    const last = active.at(-1);
    working(last ? { id: last.id, name: last.name, path: String(last.path ?? '') } : null);
    return;
  }
  if (event.type === 'phase') {
    active.length = 0;
    working(null);
  }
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
