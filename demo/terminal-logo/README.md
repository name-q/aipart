# 终端 Logo Demo

独立演示，未接入 aipart CLI，未修改主项目入口或依赖。使用项目已有的 React 18、Ink 5，纯 JavaScript ESM，无需编译。

在项目根目录执行：

```sh
# 并排展示；终端较窄时改为上下展示
node demo/terminal-logo/demo.js

# 单独展示原图静态样式
node demo/terminal-logo/demo.js static

# 单独展示运行中的开箱动画
node demo/terminal-logo/demo.js running

# 调整大小，单位为终端字符列，支持 16～96，默认 32
node demo/terminal-logo/demo.js running --width 40

# 禁用动画，显示完全打开的 Logo 并退出
node demo/terminal-logo/demo.js both --no-motion
```

动画循环为「原图展开 → 左盖顺时针闭合 → 右盖逆时针闭合 → 保持闭合 → 右盖打开 → 左盖打开」，按 Q、Esc 或 Ctrl+C 退出。两侧依次折叠到箱口的透视平面，最后合为左右两个三角面拼接的完整菱形。输出重定向或非 TTY 环境自动展示静态帧并退出。`NO_COLOR=1` 可查看单色效果。

## 两个组件

```js
import { createElement as h } from 'react';
import { render, Box } from 'ink';
import { StaticLogo, RunningLogo } from './demo/terminal-logo/index.js';

render(h(Box, { flexDirection: 'column' },
  h(StaticLogo, { width: 32 }),
  h(RunningLogo, { width: 32, duration: 2600, fps: 20 }),
));
```

| 组件 | 参数 | 默认值 | 说明 |
| --- | --- | --- | --- |
| 两者 | `width` | `32` | 字符列数，限制在 16～96；高度按原图比例计算 |
| 两者 | `color` | 未设置 `NO_COLOR` 时开启 | 原图橙金渐变；false 使用单色块 |
| RunningLogo | `duration` | `2600` | 一个开合循环的毫秒数，必须大于 0 |
| RunningLogo | `fps` | `20` | 刷新帧率，必须大于 0，上限 60 |
| RunningLogo | `paused` | `false` | 暂停在当前帧，恢复后继续 |
| RunningLogo | `reducedMotion` | `false` | 停止计时，保持完全展开，与 StaticLogo 一致 |

组件只输出 Logo，不包含标题、业务状态或快捷键。接入团队负责布局、可用终端宽度和状态切换。卸载组件会清理定时器。两个组件均需在 Ink 的 `render()` 树中使用。

## 渲染与素材

通过 Unicode 四分块字符（如 `▘`、`▞`、`▟`）在一个字符内显示 2×2 个子格，比原先半块方案的水平精度增加一倍。仅绘制有颜色的前景，不铺背景色；颜色在一个字符内合并，减少渐变噪点与白边。默认 32 列，适合紧凑展示；也可尝试 40 列。终端字符有分辨率限制，无法达到原生图片的像素精度。

`asset.js` 是根目录 `logo.png` 预生成的压缩像素素材，用于保留箱体形状和渐变。运行时仅用 Node 内置 zlib 解压，不读取根目录图片，不依赖 sips 或外部图片库。箱盖按原图三根线条的中心线进行几何重绘，展开时沿用原图轮廓，避免旋转低分辨率位图造成模糊；闭合时补全菱形顶面。底部三层箱体固定。白底边缘经过覆盖率处理后转为透明，跟随终端背景。

更换根目录 Logo 后，可在 macOS 重建素材：

```sh
node demo/terminal-logo/build-asset.js
```

组件交付时复制本目录中的 `StaticLogo.js`、`RunningLogo.js`、`LogoFrame.js`、`raster.js`、`asset.js`、`index.js` 即可。构建脚本、演示入口和测试无需接入。

## 验证

```sh
node --test demo/terminal-logo/logo.test.js
```
