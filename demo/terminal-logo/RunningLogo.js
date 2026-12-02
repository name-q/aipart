import { createElement as h, useEffect, useMemo, useState } from 'react';
import { LogoFrame } from './LogoFrame.js';
import { createLogoFrame, lidsAt } from './raster.js';

export function RunningLogo({ width = 32, duration = 2600, fps = 20,
  paused = false, reducedMotion = false, color = !('NO_COLOR' in process.env) } = {}) {
  if (!Number.isFinite(duration) || duration <= 0) throw new RangeError('duration 必须大于 0');
  if (!Number.isFinite(fps) || fps <= 0) throw new RangeError('fps 必须大于 0');
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (paused || reducedMotion) return;
    let previous = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      const delta = now - previous;
      previous = now;
      setElapsed((value) => value + delta);
    }, 1000 / Math.min(fps, 60));
    return () => clearInterval(timer);
  }, [fps, paused, reducedMotion]);
  const { leftOpenness, rightOpenness } = reducedMotion
    ? { leftOpenness: 1, rightOpenness: 1 } : lidsAt(elapsed, duration);
  const pixels = useMemo(() => createLogoFrame({ width, resolution: 2, leftOpenness, rightOpenness }),
    [width, leftOpenness, rightOpenness]);
  return h(LogoFrame, { pixels, color });
}
