import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createLogoFrame, lidsAt, lidSegments } from './raster.js';

test('展开时还原静态帧；转动箱盖时底部箱体保持固定', () => {
  const open = createLogoFrame({ width: 48 });
  const closed = createLogoFrame({ width: 48, openness: 0 });
  assert.deepEqual(open, createLogoFrame({ width: 48, openness: 1 }));
  assert.notDeepEqual(open, closed);
  assert.deepEqual(open.slice(26), closed.slice(26));
  assert.equal(open.length % 2, 0);
  assert.ok(open.flat().some((pixel) => pixel === null));
  assert.ok(open.flat().some((pixel) => /^#[0-9a-f]{6}$/.test(pixel ?? '')));
});

test('左盖先闭合、右盖后闭合；依次打开且循环边界连续', () => {
  assert.deepEqual(lidsAt(0), { leftOpenness: 1, rightOpenness: 1 });
  assert.deepEqual(lidsAt(2600), lidsAt(0));
  assert.deepEqual(lidsAt(2600 * 0.30), { leftOpenness: 0, rightOpenness: 1 });
  assert.deepEqual(lidsAt(2600 * 0.56), { leftOpenness: 0, rightOpenness: 0 });
  assert.deepEqual(lidsAt(2600 * 0.80), { leftOpenness: 0, rightOpenness: 1 });
  const closingLeft = lidsAt(2600 * 0.19);
  assert.ok(closingLeft.leftOpenness > 0 && closingLeft.leftOpenness < 1);
  assert.equal(closingLeft.rightOpenness, 1);
  assert.ok(lidsAt(2599).leftOpenness > 0.999);
  assert.throws(() => lidsAt(0, 0), RangeError);
});

test('左盖闭合不会牵动右盖，右盖闭合不会牵动左盖', () => {
  const open = createLogoFrame({ width: 48 });
  const leftClosed = createLogoFrame({ width: 48, leftOpenness: 0 });
  const rightClosed = createLogoFrame({ width: 48, rightOpenness: 0 });
  assert.deepEqual(open.map((row) => row.slice(24)), leftClosed.map((row) => row.slice(24)));
  assert.deepEqual(open.map((row) => row.slice(0, 24)), rightClosed.map((row) => row.slice(0, 24)));
});

test('盖片向内旋转，闭合后在中缝接合，顶面为无孔洞的菱形', () => {
  const open = lidSegments(1), closed = lidSegments(0);
  for (let i = 0; i < 3; i++) {
    const angle = ({ from, to }) => Math.atan2(to[1] - from[1], to[0] - from[0]);
    assert.ok(angle(closed[i]) > angle(open[i]));
    assert.ok(Math.abs(closed[i].to[0] - 0.5) < 1e-10);
  }
  const frame = createLogoFrame({ width: 96, resolution: 2, openness: 0 });
  // 在菱形内部取样，左右盖面均有覆盖，中缝附近没有透出背景的大洞。
  for (const [u, v] of [[0.5, 0.38], [0.4, 0.45], [0.6, 0.45], [0.5, 0.52]]) {
    const y = Math.floor((v - 0.11) / 0.82 * frame.length);
    assert.ok(frame[y][Math.floor(u * frame[0].length)]);
  }
});

test('所有动画帧占用相同字符尺寸，小尺寸和大尺寸均受限', () => {
  for (const width of [16, 32, 48, 96]) {
    for (const openness of [0, 0.25, 0.5, 0.75, 1]) {
      const frame = createLogoFrame({ width, openness });
      assert.equal(frame.length, Math.ceil(width * 0.82 / 2) * 2);
      assert.ok(frame.every((row) => row.length === width));
    }
  }
  assert.equal(createLogoFrame({ width: 1 })[0].length, 16);
  assert.equal(createLogoFrame({ width: 200 })[0].length, 96);
  assert.throws(() => createLogoFrame({ width: NaN }), TypeError);
});

test('独立入口在管道中自动降级，正常退出且不泄漏 ANSI 转义', () => {
  for (const mode of ['static', 'running', 'both']) {
    const result = spawnSync(process.execPath,
      [new URL('./demo.js', import.meta.url).pathname, mode, '--width', '24'],
      { encoding: 'utf8', timeout: 5000, env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' } });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /[█▀▄]/);
    assert.doesNotMatch(result.stdout, /\x1b\[/);
    assert.doesNotMatch(result.stderr, /Warning|Error/);
  }
});
