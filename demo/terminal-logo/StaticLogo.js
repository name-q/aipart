import { createElement as h, useMemo } from 'react';
import { LogoFrame } from './LogoFrame.js';
import { createLogoFrame } from './raster.js';

export function StaticLogo({ width = 32, color = !('NO_COLOR' in process.env) } = {}) {
  const pixels = useMemo(() => createLogoFrame({ width, resolution: 2 }), [width]);
  return h(LogoFrame, { pixels, color });
}
