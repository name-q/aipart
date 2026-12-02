import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { t } from '../i18n/index.js';

export const databaseName = '.aipart';
export const previousDatabaseName = '.aipart.sqlite';
export const dataPrefix = '@data/';
export const localPrefix = '@local/';
export const manifest = '@data/project';
export const ruleName = (id) => '@data/rules/' + id;

const entry = (file) => fs.lstatSync(file, { throwIfNoEntry: false });

export function hasDatabase(dir) {
  return [databaseName, previousDatabaseName].some((name) =>
    entry(path.join(dir, name))?.isFile(),
  );
}

function filesIn(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((item) => {
    const full = path.join(dir, item.name);
    return item.isDirectory() && !item.isSymbolicLink() ? filesIn(full) : [full];
  });
}

function removeEmptyLegacyDir(root) {
  const dir = path.join(root, databaseName);
  if (!entry(dir)?.isDirectory()) return;
  const files = filesIn(dir);
  if (files.length)
    throw Error(
      t('project.storage.legacyDir', {
        files: files.map((file) => path.relative(root, file)),
      }),
    );
  fs.rmSync(dir, { recursive: true });
}

export function renameDatabase(root) {
  removeEmptyLegacyDir(root);
  const previous = entry(path.join(root, previousDatabaseName));
  if (!previous) return false;
  const current = entry(path.join(root, databaseName));
  if (current)
    throw Error(t('project.storage.both'));
  if (!previous.isFile()) throw Error(t('project.storage.previousNotFile'));
  fs.renameSync(
    path.join(root, previousDatabaseName),
    path.join(root, databaseName),
  );
  return true;
}
export function localRoot(root) {
  const id = createHash('sha256').update(fs.realpathSync(root)).digest('hex');
  return path.join(
    process.env.AIPART_HOME || path.join(homedir(), '.aipart'),
    'projects',
    id,
  );
}

let databaseConstructor;
function sqlite() {
  if (databaseConstructor) return databaseConstructor;
  const emitWarning = process.emitWarning;
  // Node 22 loads this notice synchronously with the built-in module.
  process.emitWarning = function (message, ...options) {
    if (
      message ===
        'SQLite is an experimental feature and might change at any time' &&
      options[0] === 'ExperimentalWarning'
    )
      return;
    return Reflect.apply(emitWarning, this, [message, ...options]);
  };
  try {
    databaseConstructor =
      process.getBuiltinModule?.('node:sqlite')?.DatabaseSync;
  } finally {
    process.emitWarning = emitWarning;
  }
  if (!databaseConstructor) throw Error(t('project.storage.nodeVersion'));
  return databaseConstructor;
}

export function withDatabase(file, write, action) {
  const info = entry(file);
  if (!write && !info) return null;
  if (info?.isSymbolicLink()) throw Error(t('project.storage.symlink'));
  if (info && !info.isFile())
    throw Error(t('project.storage.notDatabase'));
  const Database = sqlite();
  const db = new Database(file, { readOnly: !write });
  try {
    db.exec('PRAGMA busy_timeout = 3000');
    if (write)
      db.exec(
        'CREATE TABLE IF NOT EXISTS entries (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID',
      );
    return action(db);
  } finally {
    db.close();
  }
}

export function listData(file, prefix) {
  return (
    withDatabase(file, false, (db) =>
      db
        .prepare(
          'SELECT key, value FROM entries WHERE substr(key,1,?) = ? ORDER BY key',
        )
        .all(prefix.length, prefix),
    ) ?? []
  );
}
