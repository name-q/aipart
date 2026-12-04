// AI 复核基础文件改动的结论，存在个人目录里，不随项目提交。
// 记的是复核时那些文件的指纹：文件又变了，结论就作废，需要再复核一次。
import { change, json, read } from './files.js';
import { fingerprint } from './archive.js';

const reviewFile = '@local/archive-review.json';

export function readReview(root) {
  return JSON.parse(read(root, reviewFile) ?? 'null');
}

export function reviewEdits(root, { changed, verdict, reason }) {
  return [
    change(
      root,
      reviewFile,
      json({
        hashes: fingerprint(root, changed),
        verdict,
        reason: typeof reason === 'string' ? reason.trim().slice(0, 300) : '',
        at: new Date().toISOString(),
      }),
    ),
  ];
}

export const clearReviewEdits = (root) =>
  read(root, reviewFile) === null ? [] : [change(root, reviewFile, null)];

// 复核结论是否还适用于现在这批改动。
export function reviewFor(root, changed) {
  const review = readReview(root);
  if (!review || !changed.length) return null;
  const now = fingerprint(root, changed);
  const same =
    changed.every((name) => Object.hasOwn(review.hashes, name) && review.hashes[name] === now[name]) &&
    Object.keys(review.hashes).length === changed.length;
  return same ? review : null;
}
