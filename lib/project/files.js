import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import {
  databaseName,
  dataPrefix,
  localPrefix,
  localRoot,
  withDatabase,
} from './storage.js';
import { t } from '../i18n/index.js';

export const json = (value) => JSON.stringify(value, null, 2) + '\n';

export function target(root, name) {
  if (name.startsWith(localPrefix))
    return target(localRoot(root), name.slice(localPrefix.length));
  const full = path.resolve(root, name);
  const relative = path.relative(root, full);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative))
    throw Error(t('project.files.outside', { name }));
  let cursor = root;
  for (const part of relative.split(path.sep)) {
    cursor = path.join(cursor, part);
    if (fs.lstatSync(cursor, { throwIfNoEntry: false })?.isSymbolicLink())
      throw Error(t('project.files.symlink', { name }));
  }
  return full;
}

export function read(root, name) {
  if (name.startsWith(dataPrefix)) {
    return (
      withDatabase(
        target(root, databaseName),
        false,
        (db) =>
          db
            .prepare('SELECT value FROM entries WHERE key = ?')
            .get(name.slice(dataPrefix.length))?.value,
      ) ?? null
    );
  }
  const file = target(root, name);
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

export function change(root, name, after) {
  return { name, before: read(root, name), after };
}

function replace(root, { name, after }) {
  const file = target(root, name);
  if (after === null) return fs.rmSync(file, { force: true });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + randomUUID();
  try {
    fs.writeFileSync(tmp, after, {
      flag: 'wx',
      mode: fs.statSync(file, { throwIfNoEntry: false })?.mode ?? 0o644,
    });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function writeRows(root, edits) {
  if (!edits.length) return;
  withDatabase(target(root, databaseName), true, (db) => {
    db.exec('BEGIN IMMEDIATE');
    const get = db.prepare('SELECT value FROM entries WHERE key = ?');
    const remove = db.prepare('DELETE FROM entries WHERE key = ?');
    const save = db.prepare(
      'INSERT INTO entries(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
    );
    for (const { name, before, after } of edits) {
      const key = name.slice(dataPrefix.length);
      if ((get.get(key)?.value ?? null) !== before)
        throw Error(t('project.files.rulesChanged'));
      if (after === null) remove.run(key);
      else save.run(key, after);
    }
    db.exec('COMMIT');
  });
}

// 写入时为了放锁会先建好项目的个人目录。写完如果里面什么也没有（只是删了东西，或者
// 改的都是项目里的文件），就把空目录删掉，免得每个碰过的项目都留下一个空目录。
function dropIfEmpty(dir) {
  try {
    fs.rmdirSync(dir);
  } catch {
    // 目录里还有文件，或者已经不在了，都不用处理。
  }
}

export function apply(root, changes, validate) {
  if (!changes.some((c) => c.before !== c.after)) return;
  const dir = localRoot(root);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = path.join(dir, 'write.lock');
  try {
    fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
  } catch (e) {
    if (e.code === 'EEXIST')
      throw Error(t('project.files.busy'));
    throw e;
  }
  const journal = '@local/transaction.json';
  try {
    if (read(root, journal) !== null)
      throw Error(t('project.files.interrupted'));
    const edits = changes.filter((c) => c.before !== c.after);
    for (const c of changes) {
      if (read(root, c.name) !== c.before)
        throw Error(t('project.files.fileChanged', { name: c.name }));
    }
    if (!edits.length) return;
    replace(root, { name: journal, after: json(edits) });
    const files = edits.filter((c) => !c.name.startsWith(dataPrefix));
    const rows = edits.filter((c) => c.name.startsWith(dataPrefix));
    for (const c of files) replace(root, c);
    try {
      validate?.();
      writeRows(root, rows);
    } catch (error) {
      for (const c of files)
        if (read(root, c.name) !== c.after)
          throw Error(t('project.files.changedDuringValidation'));
      for (const c of [...files].reverse())
        replace(root, { name: c.name, after: c.before });
      replace(root, { name: journal, after: null });
      throw error;
    }
    replace(root, { name: journal, after: null });
  } finally {
    fs.unlinkSync(lock);
    dropIfEmpty(dir);
  }
}

export function recover(root) {
  const lock = target(root, '@local/write.lock');
  if (fs.existsSync(lock)) {
    const pid = Number(fs.readFileSync(lock, 'utf8'));
    if (!Number.isSafeInteger(pid) || pid <= 0) throw Error(t('project.files.badLock'));
    try {
      process.kill(pid, 0);
      throw Error(t('project.files.stillRunning'));
    } catch (e) {
      if (e.code !== 'ESRCH') throw e;
    }
    fs.unlinkSync(lock);
  }
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
  try {
    const journal = '@local/transaction.json';
    const edits = JSON.parse(read(root, journal) ?? '[]');
    for (const c of edits) {
      if (![c.before, c.after].includes(read(root, c.name)))
        throw Error(t('project.files.otherChange', { name: c.name }));
    }
    const rows = [];
    for (const c of edits.reverse()) {
      if (c.name.startsWith(dataPrefix)) {
        const current = read(root, c.name);
        if (current !== c.before)
          rows.push({ name: c.name, before: current, after: c.before });
      } else replace(root, { name: c.name, after: c.before });
    }
    writeRows(root, rows);
    replace(root, { name: journal, after: null });
  } finally {
    fs.unlinkSync(lock);
    dropIfEmpty(path.dirname(lock));
  }
}

