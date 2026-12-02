import { inflateSync } from 'node:zlib';
// 终端标志：底部箱体取自 logo.png，箱盖按三根线条重绘，可做开合动画。
import { size, pixels } from '../assets/logo-pixels.js';
import { t as tr } from '../i18n/index.js';

const rgb = inflateSync(Buffer.from(pixels, 'base64'));
const split = 0.456;
const transparent = [0, 0, 0, 0];

function pixel(x, y, layer) {
  if (x < 0 || y < 0 || x >= size || y >= size) return transparent;
  if (layer === 'base' ? y / size < split : y / size >= split) return transparent;
  if (layer === 'left' && x >= size / 2) return transparent;
  if (layer === 'right' && x < size / 2) return transparent;
  const at = (y * size + x) * 3;
  const r = rgb[at], g = rgb[at + 1], b = rgb[at + 2];
  // 原图是白底。去掉白色并还原边缘透明度，避免深色终端出现白框。
  // 用该高度的实色估算覆盖率，避免把白底抗锯齿当作浅色实体放大。
  const inkBlue = y / size < split ? 150 : Math.max(0, 95 - (y / size - split) * 240);
  const alpha = Math.min(1, (255 - b) / (255 - inkBlue));
  return [r, g, b].map((v) => Math.max(0, Math.min(255 * alpha,
    v - 255 * (1 - alpha)))).concat(alpha);
}

function sample(x, y, layer) {
  const sx = x * size - 0.5, sy = y * size - 0.5;
  const ix = Math.floor(sx), iy = Math.floor(sy);
  const fx = sx - ix, fy = sy - iy;
  const out = [0, 0, 0, 0];
  for (let dy = 0; dy < 2; dy++) {
    for (let dx = 0; dx < 2; dx++) {
      const p = pixel(ix + dx, iy + dy, layer);
      const weight = (dx ? fx : 1 - fx) * (dy ? fy : 1 - fy);
      for (let i = 0; i < 4; i++) out[i] += p[i] * weight;
    }
  }
  return out;
}

function onStroke(x, y, from, to, radius) {
  const dx = to[0] - from[0], dy = to[1] - from[1];
  const t = clamp(((x - from[0]) * dx + (y - from[1]) * dy) / (dx * dx + dy * dy), 0, 1);
  return Math.hypot(x - from[0] - dx * t, y - from[1] - dy * t) <= radius;
}

const openLid = [
  [[0.052, 0.342], [0.367, 0.225]],
  [[0.150, 0.402], [0.391, 0.318]],
  [[0.218, 0.456], [0.408, 0.407]],
];
const lerp = (a, b, t) => a + (b - a) * t;

/** 三根线在透视平面内折叠；闭合后箱口为四边相接的菱形。 */
export function lidSegments(openness = 1) {
  const closed = 1 - clamp(openness, 0, 1);
  return openLid.map(([a, b], i) => {
    const t = i * 0.36;
    // 左铰链：菱形左顶点→上顶点；中缝：下顶点→上顶点。
    const hinge = [lerp(0.205, 0.5, t), lerp(0.456, 0.343, t)];
    const seam = [0.5, lerp(0.57, 0.343, t)];
    const from = [lerp(a[0], hinge[0], closed),
      lerp(a[1], hinge[1], closed) - Math.sin(Math.PI * closed) * 0.035];
    const angle = lerp(Math.atan2(b[1] - a[1], b[0] - a[0]),
      Math.atan2(seam[1] - hinge[1], seam[0] - hinge[0]), closed);
    const length = lerp(Math.hypot(b[0] - a[0], b[1] - a[1]),
      Math.hypot(seam[0] - hinge[0], seam[1] - hinge[1]), closed);
    return { from, to: [from[0] + Math.cos(angle) * length,
      from[1] + Math.sin(angle) * length], radius: lerp(0.025, 0.013, closed) };
  });
}

function lid(x, y, side, openness, segments) {
  if (side === 'right') x = 1 - x;
  if (x > 0.5) return transparent;
  const closed = 1 - openness;
  const stripe = segments.some(({ from, to, radius }) => onStroke(x, y, from, to, radius));
  const rim = closed > 0 && onStroke(x, y, [0.205, 0.456], [0.5, 0.343], 0.013 * closed);
  // 最后一段动作让三根线合成平整盖面；左右两个三角面拼成闭合菱形。
  const along = (x - 0.205) / 0.295;
  const insideFace = along >= 0 && along <= 1
    && y >= 0.456 - along * 0.113 && y <= 0.456 + along * 0.114;
  const faceAlpha = insideFace ? clamp((closed - 0.76) / 0.24, 0, 1) : 0;
  if (!stripe && !rim && !faceAlpha) return transparent;
  // 少量稳定的品牌色，避免旋转图片时的白边、插值噪声和浅色拖影。
  const alpha = stripe ? 1 : rim ? closed : 0;
  const color = y < 0.32 ? [255, 213, 137] : y < 0.42 ? [255, 206, 111] : [255, 193, 77];
  const face = side === 'left' ? [255, 214, 133] : [255, 198, 92];
  return over(face.map((v) => v * faceAlpha).concat(faceAlpha),
    color.map((v) => v * alpha).concat(alpha));
}

function over(front, back) {
  return front.map((value, i) => value + back[i] * (1 - front[3]));
}

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

/** 返回固定尺寸的像素矩阵；openness=1 与静态原图一致。 */
export function createLogoFrame({ width = 32, openness = 1, resolution = 1,
  leftOpenness = openness, rightOpenness = openness } = {}) {
  if (![width, openness, leftOpenness, rightOpenness].every(Number.isFinite)) {
    throw new TypeError(tr('ui.logo.badSize'));
  }
  width = clamp(Math.round(width), 16, 96);
  resolution = resolution === 2 ? 2 : 1;
  leftOpenness = clamp(leftOpenness, 0, 1);
  rightOpenness = clamp(rightOpenness, 0, 1);
  const height = Math.ceil(width * 0.82 / 2) * 2;
  const pixelWidth = width * resolution;
  const left = lidSegments(leftOpenness), right = lidSegments(rightOpenness);
  return Array.from({ length: height }, (_, y) =>
    Array.from({ length: pixelWidth }, (_, x) => {
      const sum = [0, 0, 0, 0];
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const u = (x + (dx + 0.5) / 2) / pixelWidth;
          const v = 0.11 + (y + (dy + 0.5) / 2) / height * 0.82;
          const p = over(sample(u, v, 'base'),
            over(lid(u, v, 'left', leftOpenness, left), lid(u, v, 'right', rightOpenness, right)));
          for (let i = 0; i < 4; i++) sum[i] += p[i] / 4;
        }
      }
      if (sum[3] < 0.5) return null;
      // 轻度量化，减少 Ink 节点与每帧输出量，同时保留原图渐变。
      return '#' + sum.slice(0, 3).map((v) =>
        clamp(Math.round(v / sum[3] / 8) * 8, 0, 255).toString(16).padStart(2, '0')).join('');
    }));
}

/** 左盖先顺时针闭合，右盖再逆时针闭合；停留后按相反次序打开。 */
export function lidsAt(elapsed, duration = 2600) {
  if (!Number.isFinite(duration) || duration <= 0) throw new RangeError(tr('ui.logo.badDuration'));
  const t = ((elapsed % duration) + duration) % duration / duration;
  const ease = (v) => (1 - Math.cos(Math.PI * v)) / 2;
  const ramp = (start, end) => ease(clamp((t - start) / (end - start), 0, 1));
  return {
    leftOpenness: 1 - ramp(0.08, 0.30) + ramp(0.80, 1),
    rightOpenness: 1 - ramp(0.30, 0.52) + ramp(0.60, 0.80),
  };
}
