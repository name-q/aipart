import { confirm, panel, tty } from '../ui/index.js';

export async function approveOrSkip(lines) {
  panel('待发布解决方案摘要', lines, 'warn');
  if (!tty) return false;
  return confirm('确认发布该审阅后的方案草稿到 Platform？', { paged: true });
}
