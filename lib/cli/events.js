// 把 AI 任务的事件转成时间线上的一行。
import { notify } from '../ui/index.js';

const toolVerbs = {
  list_files: '列出',
  read_file: '读取',
  search: '搜索',
  Read: '读取',
  Glob: '查找',
  Grep: '搜索',
  LS: '列出',
  WebFetch: '访问',
  WebSearch: '搜索网页',
  TodoWrite: '更新计划',
  Task: '子任务',
};
const writeTools = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const commandTools = new Set(['Bash', 'BashOutput']);

export function printEvent(event) {
  if (event.type === 'phase')
    notify(
      '\n' +
        (event.skipped ? '✓ ' : '▸ ') +
        '第 ' +
        (event.index + 1) +
        '/' +
        event.total +
        ' 步 · ' +
        event.label +
        (event.skipped ? '（上次已完成）' : ''),
    );
  if (event.type === 'tool') {
    const target = String(event.path ?? event.query ?? '').slice(0, 160);
    const name = toolVerbs[event.name] ?? event.name;
    if (writeTools.has(event.name)) notify('  ◆ 写入 ' + target);
    else if (commandTools.has(event.name)) notify('  ◆ 执行 ' + target);
    else notify('  ◇ ' + name + ' ' + target);
  }
  if (event.type === 'write') notify('  ◆ 写入 ' + event.path);
  if (event.type === 'command') notify('  ◆ 执行 ' + event.command);
  if (event.type === 'done' && event.lines.length)
    for (const line of event.lines) notify('  ✓ ' + line);
  if (event.type === 'retry') notify('  ↺ 回执需要修正：' + event.reason);
}
