/** 为聊天输入区域提供雪花视觉效果。 */

import { useEffect, useRef } from 'react';

const PILE_SPACING = 6;
const CORNER_RADIUS = 20;
const SHELL_OUTSET = 5;
const SHELL_RADIUS = 24;

interface SnowPalette {
  flakeCore: string;
  flakeMid: string;
  flakeGlow: string;
  powderTop: string;
  powderBottom: string;
  rimStroke: string;
  rimHighlight: string;
  frostCrystal: string;
  frostDust: string;
  frostSpark: string;
  washRgb: string;
  washRightAlpha: number;
  washLeftAlpha: number;
}

const lightPalette: SnowPalette = {
  flakeCore: 'rgba(92, 152, 216, 0.98)',
  flakeMid: 'rgba(114, 168, 224, 0.68)',
  flakeGlow: 'rgba(166, 206, 245, 0)',
  powderTop: 'rgba(232, 244, 255, 0.96)',
  powderBottom: 'rgba(194, 220, 248, 0.88)',
  rimStroke: 'rgba(112, 164, 218, 0.78)',
  rimHighlight: 'rgba(255, 255, 255, 0.84)',
  frostCrystal: '#6ca3db',
  frostDust: '#84b4e3',
  frostSpark: '#ffffff',
  washRgb: '202, 226, 250',
  washRightAlpha: 0.52,
  washLeftAlpha: 0.38,
};

const darkPalette: SnowPalette = {
  flakeCore: 'rgba(218, 236, 255, 0.96)',
  flakeMid: 'rgba(155, 198, 242, 0.52)',
  flakeGlow: 'rgba(140, 188, 238, 0)',
  powderTop: 'rgba(196, 224, 250, 0.44)',
  powderBottom: 'rgba(130, 174, 222, 0.24)',
  rimStroke: 'rgba(176, 212, 248, 0.62)',
  rimHighlight: 'rgba(235, 246, 255, 0.34)',
  frostCrystal: '#9cc6ef',
  frostDust: '#8dbce8',
  frostSpark: '#e6f2ff',
  washRgb: '116, 164, 218',
  washRightAlpha: 0.22,
  washLeftAlpha: 0.16,
};

interface SnowParticle {
  x: number;
  y: number;
  radius: number;
  speed: number;
  wind: number;
  phase: number;
  swayFreq: number;
  swayAmp: number;
  opacity: number;
  layer: 0 | 1 | 2;
}

function seededRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function rimOffset(x: number, width: number) {
  const distanceFromSide = Math.min(x, width - x, SHELL_RADIUS);
  if (distanceFromSide <= 0) return SHELL_RADIUS;
  return SHELL_RADIUS - Math.sqrt(Math.max(0, SHELL_RADIUS ** 2 - (SHELL_RADIUS - distanceFromSide) ** 2));
}

function smoothstep(t: number) {
  return t * t * (3 - 2 * t);
}

/** 1D 平滑值噪声，用于生成自然非周期起伏的顶部雪脊 */
function createValueNoise1D(seed: number, length: number) {
  const random = seededRandom(seed);
  const values = new Float32Array(length + 2);
  for (let i = 0; i < values.length; i += 1) {
    values[i] = random();
  }
  return (position: number) => {
    const clamped = Math.max(0, Math.min(length, position));
    const idx = Math.floor(clamped);
    const frac = smoothstep(clamped - idx);
    return values[idx] * (1 - frac) + values[idx + 1] * frac;
  };
}

function buildBaseSnowProfile(width: number) {
  const samples = Math.ceil(width / 2) + 2;
  const profile = new Float32Array(samples);
  const lowNoise = createValueNoise1D(31013, Math.ceil(width / 64) + 2);
  const midNoise = createValueNoise1D(52189, Math.ceil(width / 22) + 2);
  const fineNoise = createValueNoise1D(79241, Math.ceil(width / 7) + 2);

  for (let i = 0; i < samples; i += 1) {
    const x = i * 2;
    const low = lowNoise(x / 58);
    const mid = midNoise(x / 19);
    const fine = fineNoise(x / 6.5);
    // 偶尔形成柔和的小雪峰，整体自然贴合外框顶边
    const mound = Math.pow(mid, 1.72) * 2.85;
    profile[i] = 1.55 + low * 1.5 + mound + fine * 0.75;
  }
  return profile;
}

/** 预渲染单个羽化柔光雪粒 Sprite，用于 60fps 高性能柔和绘制 */
function createFlakeSprite(palette: SnowPalette) {
  const size = 24;
  const half = size / 2;
  const sprite = document.createElement('canvas');
  sprite.width = size;
  sprite.height = size;
  const ctx = sprite.getContext('2d');
  if (!ctx) return sprite;

  const grad = ctx.createRadialGradient(half, half, 0.4, half, half, half);
  grad.addColorStop(0, palette.flakeCore);
  grad.addColorStop(0.32, palette.flakeMid);
  grad.addColorStop(0.74, palette.flakeGlow);
  grad.addColorStop(1, palette.flakeGlow);
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(half, half, half, 0, Math.PI * 2);
  ctx.fill();
  return sprite;
}

/** 递归绘制分形羽状冰窗花（Dendritic Frost Crystal） */
function drawFrostDendrite(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  length: number,
  angle: number,
  depth: number,
  alpha: number,
  random: () => number,
) {
  if (length < 2.2 || alpha < 0.03) return;

  const endX = x + Math.cos(angle) * length;
  const endY = y + Math.sin(angle) * length;

  ctx.globalAlpha = Math.min(0.85, alpha);
  ctx.lineWidth = depth >= 2 ? 0.78 : depth === 1 ? 0.52 : 0.36;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(endX, endY);
  ctx.stroke();

  if (depth <= 0) return;

  const branchStops = depth >= 2 ? [0.28, 0.56, 0.80] : [0.38, 0.72];
  for (const stop of branchStops) {
    const bx = x + (endX - x) * stop;
    const by = y + (endY - y) * stop;
    const taper = 1 - stop * 0.32;
    for (const side of [-1, 1]) {
      if (random() < 0.14) continue;
      const spread = (0.58 + random() * 0.34) * side;
      const childLen = length * (0.34 + random() * 0.22) * taper;
      drawFrostDendrite(
        ctx,
        bx,
        by,
        childLen,
        angle + spread,
        depth - 1,
        alpha * (0.64 + random() * 0.16),
        random,
      );
    }
  }
}

function makeFrostTexture(width: number, height: number, ratio: number, palette: SnowPalette) {
  const layer = document.createElement('canvas');
  layer.width = Math.ceil(width * ratio);
  layer.height = Math.ceil(height * ratio);
  const ctx = layer.getContext('2d');
  if (!ctx) return layer;

  const random = seededRandom(46997);
  const rightReach = Math.min(200, width * 0.32);
  const leftReach = Math.min(82, width * 0.14);

  ctx.scale(ratio, ratio);
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(0, 0, width, height, CORNER_RADIUS);
  ctx.clip();

  // 1. 右上角与右侧边缘柔和冰蓝霜雾
  const rightTopWash = ctx.createRadialGradient(width + 6, -6, 4, width + 6, -6, rightReach);
  rightTopWash.addColorStop(0, `rgba(${palette.washRgb}, ${palette.washRightAlpha})`);
  rightTopWash.addColorStop(0.42, `rgba(${palette.washRgb}, ${(palette.washRightAlpha * 0.44).toFixed(3)})`);
  rightTopWash.addColorStop(1, `rgba(${palette.washRgb}, 0)`);
  ctx.fillStyle = rightTopWash;
  ctx.fillRect(width - rightReach, 0, rightReach, height);

  const rightSideWash = ctx.createRadialGradient(
    width + 10,
    height * 0.66,
    4,
    width + 10,
    height * 0.66,
    Math.min(130, width * 0.20),
  );
  rightSideWash.addColorStop(0, `rgba(${palette.washRgb}, ${(palette.washRightAlpha * 0.68).toFixed(3)})`);
  rightSideWash.addColorStop(0.55, `rgba(${palette.washRgb}, ${(palette.washRightAlpha * 0.22).toFixed(3)})`);
  rightSideWash.addColorStop(1, `rgba(${palette.washRgb}, 0)`);
  ctx.fillStyle = rightSideWash;
  ctx.fillRect(width - rightReach, 0, rightReach, height);

  // 2. 左下角与左侧边轻薄冷霜晕染（保持中间与顶边左段清透纯白）
  const leftBottomWash = ctx.createRadialGradient(-8, height * 0.80, 2, -8, height * 0.80, leftReach);
  leftBottomWash.addColorStop(0, `rgba(${palette.washRgb}, ${palette.washLeftAlpha})`);
  leftBottomWash.addColorStop(0.52, `rgba(${palette.washRgb}, ${(palette.washLeftAlpha * 0.30).toFixed(3)})`);
  leftBottomWash.addColorStop(1, `rgba(${palette.washRgb}, 0)`);
  ctx.fillStyle = leftBottomWash;
  ctx.fillRect(0, 0, leftReach, height);

  // 3. 细腻霜粉颗粒（右侧密集渐消 + 左侧轻薄霜尘）
  ctx.fillStyle = palette.frostDust;
  for (let i = 0; i < 920; i += 1) {
    const inward = rightReach * Math.pow(random(), 2.15);
    const x = width - 1 - inward;
    const y = height * Math.pow(random(), 0.92);
    const edgeWeight = Math.pow(1 - inward / rightReach, 1.3);
    const cornerBoost = 0.55 + 0.45 * (1 - y / Math.max(1, height));
    const size = 0.4 + random() * 1.15;
    ctx.globalAlpha = edgeWeight * cornerBoost * (0.12 + random() * 0.36);
    ctx.fillRect(x, y, size, size);
  }

  for (let i = 0; i < 290; i += 1) {
    const inward = leftReach * Math.pow(random(), 2.25);
    const x = 1 + inward;
    const y = height * (0.08 + 0.92 * Math.pow(random(), 0.85));
    const edgeWeight = Math.pow(1 - inward / leftReach, 1.35);
    const size = 0.35 + random() * 0.95;
    ctx.globalAlpha = edgeWeight * (0.10 + random() * 0.28);
    ctx.fillRect(x, y, size, size);
  }

  // 少量透亮霜白反光微粒
  ctx.fillStyle = palette.frostSpark;
  for (let i = 0; i < 160; i += 1) {
    const onRight = i < 120;
    const reach = onRight ? rightReach * 0.72 : leftReach * 0.65;
    const inward = reach * Math.pow(random(), 2.1);
    const x = onRight ? width - 2 - inward : 2 + inward;
    const y = height * random();
    ctx.globalAlpha = (1 - inward / reach) * (0.28 + random() * 0.42);
    const size = 0.6 + random() * 0.9;
    ctx.fillRect(x, y, size, size);
  }

  // 4. 递归分形羽状冰窗花（右上角密集扇形 + 右侧边 + 顶边右段 + 左侧边/左下角）
  ctx.strokeStyle = palette.frostCrystal;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // 右上角主扇形冰花集群
  for (let i = 0; i < 16; i += 1) {
    const t = i / 15;
    const fromTop = i % 2 === 0;
    const x = fromTop ? width - 4 - Math.pow(t, 1.45) * Math.min(138, rightReach * 0.68) : width - 1;
    const y = fromTop ? 1 + random() * 3 : 4 + Math.pow(t, 1.25) * Math.min(height - 8, 92);
    const proximity = fromTop ? 1 - (width - x) / rightReach : 1 - (y / Math.max(1, height)) * 0.45;
    const baseAngle = fromTop
      ? Math.PI * (0.48 + (1 - proximity) * 0.16 + (random() - 0.5) * 0.22)
      : Math.PI * (0.86 + (random() - 0.5) * 0.28);
    const len = (14 + random() * 28) * (0.45 + 0.55 * proximity);
    const alpha = (0.18 + random() * 0.26) * Math.max(0.25, proximity);
    drawFrostDendrite(ctx, x, y, len, baseAngle, len > 24 ? 2 : 1, alpha, random);
  }

  // 右上圆角焦点放射长冰针（标志性窗角霜花）
  for (let i = 0; i < 7; i += 1) {
    const spread = Math.PI * (0.56 + (i / 6) * 0.38 + (random() - 0.5) * 0.06);
    const len = 24 + random() * 26;
    drawFrostDendrite(
      ctx,
      width - 3 - random() * 6,
      3 + random() * 6,
      len,
      spread,
      2,
      0.26 + random() * 0.22,
      random,
    );
  }

  // 右侧中下段柔和冰针
  for (let i = 0; i < 10; i += 1) {
    const y = height * (0.34 + random() * 0.62);
    const angle = Math.PI * (0.82 + random() * 0.34);
    const len = 8 + random() * 18;
    drawFrostDendrite(ctx, width - 1, y, len, angle, 1, 0.14 + random() * 0.20, random);
  }

  // 左侧边与左下角细腻冰晶
  for (let i = 0; i < 12; i += 1) {
    const fromBottom = i >= 8;
    const x = fromBottom ? 6 + random() * Math.min(54, leftReach * 0.62) : 1;
    const y = fromBottom ? height - 1 : height * (0.26 + random() * 0.68);
    const angle = fromBottom
      ? -Math.PI * (0.28 + random() * 0.34)
      : (random() - 0.5) * Math.PI * 0.44;
    const len = 7 + random() * 14;
    drawFrostDendrite(ctx, x, y, len, angle, 1, 0.14 + random() * 0.18, random);
  }

  ctx.restore();
  return layer;
}

function paintRim(
  ctx: CanvasRenderingContext2D,
  width: number,
  rim: number,
  baseProfile: Float32Array,
  pile: Float32Array,
  palette: SnowPalette,
) {
  const firstX = 12;
  const lastX = firstX + 2 * Math.floor((width - 24) / 2);
  if (lastX <= firstX) return;

  // 积雪坐落在外层双环壳体的顶部外沿之上，完整自然露出
  const shelfY = rim - SHELL_OUTSET;
  const topPoints: Array<[number, number]> = [];
  let minY = shelfY;

  for (let x = firstX; x <= lastX; x += 2) {
    const snowColumn = x / PILE_SPACING;
    const index = Math.floor(snowColumn);
    const fraction = snowColumn - index;
    const dynamicPile = (pile[index] ?? 0) * (1 - fraction) + (pile[index + 1] ?? 0) * fraction;
    const baseHeight = baseProfile[x >> 1] ?? 1.9;

    // 在两端圆角过渡处优雅收尖贴合外环曲线
    const edgeDist = Math.min(x - firstX, lastX - x);
    const taper = smoothstep(Math.min(1, edgeDist / 20));
    const baseLine = shelfY + rimOffset(x, width) + 0.6;
    const topY = baseLine - (baseHeight + dynamicPile) * taper;
    if (topY < minY) minY = topY;
    topPoints.push([x, topY]);
  }

  const grad = ctx.createLinearGradient(0, minY - 1, 0, shelfY + 5);
  grad.addColorStop(0, palette.powderTop);
  grad.addColorStop(1, palette.powderBottom);

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(firstX, shelfY + rimOffset(firstX, width) + 0.6);
  for (const [x, y] of topPoints) {
    ctx.lineTo(x, y);
  }
  for (let x = lastX; x >= firstX; x -= 2) {
    ctx.lineTo(x, shelfY + rimOffset(x, width) + 0.6);
  }
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();

  // 顶部内侧柔白雪檐高光
  ctx.beginPath();
  for (let i = 0; i < topPoints.length; i += 1) {
    const [x, y] = topPoints[i];
    if (i === 0) ctx.moveTo(x, y + 0.85);
    else ctx.lineTo(x, y + 0.85);
  }
  ctx.strokeStyle = palette.rimHighlight;
  ctx.lineWidth = 0.85;
  ctx.lineJoin = 'round';
  ctx.stroke();

  // 顶部外沿纤细冰蓝轮廓线
  ctx.beginPath();
  for (let i = 0; i < topPoints.length; i += 1) {
    const [x, y] = topPoints[i];
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = palette.rimStroke;
  ctx.lineWidth = 0.9;
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.restore();
}

function attachSnowCanvas(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return undefined;

  const random = seededRandom(8128);
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let width = 0;
  let height = 0;
  let rim = 0;
  let palette = lightPalette;
  let texture: HTMLCanvasElement | undefined;
  let flakeSprite: HTMLCanvasElement | undefined;
  let baseProfile = new Float32Array(0);
  let pile = new Float32Array(0);
  let pileBuffer = new Float32Array(0);
  let flakes: SnowParticle[] = [];
  let frame = 0;
  let lastTime = 0;
  let playing = true;

  function spawn(flake: SnowParticle, initial: boolean) {
    const roll = random();
    const layer: 0 | 1 | 2 = roll < 0.46 ? 0 : roll < 0.85 ? 1 : 2;
    flake.layer = layer;
    flake.x = 10 + random() * Math.max(10, width - 20);
    flake.y = initial ? random() * rim : -4 - random() * 24;
    if (layer === 0) {
      flake.radius = 0.85 + random() * 0.52;
      flake.speed = 13 + random() * 11;
      flake.opacity = 0.38 + random() * 0.30;
      flake.swayAmp = 4 + random() * 5;
    } else if (layer === 1) {
      flake.radius = 1.38 + random() * 0.72;
      flake.speed = 21 + random() * 14;
      flake.opacity = 0.60 + random() * 0.30;
      flake.swayAmp = 6 + random() * 7;
    } else {
      flake.radius = 2.05 + random() * 0.75;
      flake.speed = 30 + random() * 14;
      flake.opacity = 0.70 + random() * 0.26;
      flake.swayAmp = 8 + random() * 8;
    }
    flake.wind = -3.2 + random() * 6.8;
    flake.phase = random() * Math.PI * 2;
    flake.swayFreq = 0.85 + random() * 1.15;
  }

  function draw() {
    if (!ctx || !width) return;
    ctx.clearRect(0, 0, width, height);
    if (texture) {
      ctx.drawImage(texture, 0, rim, width, height - rim);
    }
    paintRim(ctx, width, rim, baseProfile, pile, palette);
    if (!playing || reducedMotion.matches || !flakeSprite) return;

    for (const flake of flakes) {
      if (flake.y < -4 || flake.y > rim - SHELL_OUTSET + 4) continue;
      const topFade = smoothstep(Math.min(1, Math.max(0, (flake.y + 4) / 28)));
      const sideDist = Math.min(flake.x, width - flake.x);
      const sideFade = smoothstep(Math.min(1, Math.max(0, sideDist / 22)));
      const alpha = topFade * sideFade * flake.opacity;
      if (alpha <= 0.01) continue;

      const drawSize = flake.radius * 2.35;
      ctx.globalAlpha = alpha;
      ctx.drawImage(flakeSprite, flake.x - drawSize / 2, flake.y - drawSize / 2, drawSize, drawSize);
    }
    ctx.globalAlpha = 1;
  }

  function step(now: number) {
    const elapsed = lastTime ? now - lastTime : 16.67;
    lastTime = now;
    const seconds = Math.min(elapsed, 50) / 1000;

    // 缓慢融化 + 轻度邻域平滑扩散，保持柔和自然的雪堆曲线
    const melt = 1 - seconds * 0.042;
    const diffuse = Math.min(0.18, seconds * 1.6);
    for (let i = 0; i < pile.length; i += 1) {
      const left = pile[Math.max(0, i - 1)];
      const center = pile[i];
      const right = pile[Math.min(pile.length - 1, i + 1)];
      pileBuffer[i] = (center + (left + right - 2 * center) * diffuse) * melt;
    }
    pile.set(pileBuffer);

    for (const flake of flakes) {
      flake.phase += seconds * flake.swayFreq;
      flake.x += (flake.wind + Math.sin(flake.phase) * flake.swayAmp) * seconds;
      flake.y += flake.speed * seconds;

      if (flake.x < 4 || flake.x > width - 4) {
        spawn(flake, false);
        continue;
      }

      const column = Math.max(0, Math.min(pile.length - 1, Math.round(flake.x / PILE_SPACING)));
      const baseHeight = baseProfile[Math.min(baseProfile.length - 1, Math.max(0, Math.floor(flake.x / 2)))] ?? 1.9;
      const snowline = rim - SHELL_OUTSET + rimOffset(flake.x, width) - baseHeight - pile[column];

      if (flake.y + flake.radius * 0.55 >= snowline) {
        const gain = flake.radius * 0.15;
        const weights = [0.08, 0.22, 0.4, 0.22, 0.08];
        for (let offset = -2; offset <= 2; offset += 1) {
          const idx = column + offset;
          if (idx >= 0 && idx < pile.length) {
            pile[idx] = Math.min(4.2, pile[idx] + gain * weights[offset + 2]);
          }
        }
        spawn(flake, false);
      }
    }

    draw();
    frame = window.requestAnimationFrame(step);
  }

  function sync() {
    if (frame) window.cancelAnimationFrame(frame);
    frame = 0;
    lastTime = 0;
    draw();
    if (playing && width > 0 && !reducedMotion.matches && document.visibilityState !== 'hidden') {
      frame = window.requestAnimationFrame(step);
    }
  }

  function resize() {
    if (!ctx) return;
    const geometry = canvas.getBoundingClientRect();
    const nextWidth = Math.floor(geometry.width);
    const nextHeight = Math.floor(geometry.height);
    const nextRim = -canvas.offsetTop;
    const nextPalette = canvas.closest('.dark') ? darkPalette : lightPalette;

    if (nextWidth < 30 || nextRim <= 0 || nextHeight <= nextRim) {
      width = 0;
      sync();
      return;
    }

    const sizeChanged = nextWidth !== width || nextHeight !== height || nextRim !== rim;
    const themeChanged = nextPalette !== palette;
    if (!sizeChanged && !themeChanged && texture) return;

    const oldWidth = width;
    const oldPile = pile;
    width = nextWidth;
    height = nextHeight;
    rim = nextRim;
    palette = nextPalette;

    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.ceil(width * ratio);
    canvas.height = Math.ceil(height * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);

    texture = makeFrostTexture(width, height - rim, ratio, palette);
    flakeSprite = createFlakeSprite(palette);
    baseProfile = buildBaseSnowProfile(width);

    pile = new Float32Array(Math.ceil(width / PILE_SPACING) + 1);
    pileBuffer = new Float32Array(pile.length);
    for (let i = 0; i < pile.length && oldWidth; i += 1) {
      pile[i] = oldPile[Math.round((i * oldWidth) / width)] ?? 0;
    }

    const flakeCount = Math.max(28, Math.min(54, Math.round(width / 16)));
    if (flakes.length !== flakeCount || sizeChanged) {
      flakes = Array.from({ length: flakeCount }, () => {
        const flake: SnowParticle = {
          x: 0,
          y: 0,
          radius: 0,
          speed: 0,
          wind: 0,
          phase: 0,
          swayFreq: 1,
          swayAmp: 5,
          opacity: 0,
          layer: 0,
        };
        spawn(flake, true);
        return flake;
      });
    }

    sync();
  }

  const sizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : undefined;
  sizeObserver?.observe(canvas);
  const themeObserver = new MutationObserver(resize);
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  reducedMotion.addEventListener('change', sync);
  document.addEventListener('visibilitychange', sync);
  resize();

  return {
    setPlaying(next: boolean) {
      playing = next;
      sync();
    },
    dispose() {
      if (frame) window.cancelAnimationFrame(frame);
      sizeObserver?.disconnect();
      themeObserver.disconnect();
      reducedMotion.removeEventListener('change', sync);
      document.removeEventListener('visibilitychange', sync);
    },
  };
}

export function ChatComposerSnow({ playing = true }: { playing?: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const animationRef = useRef<ReturnType<typeof attachSnowCanvas>>(undefined);

  useEffect(() => {
    if (!canvasRef.current || typeof window.matchMedia !== 'function') return;
    animationRef.current = attachSnowCanvas(canvasRef.current);
    return () => animationRef.current?.dispose();
  }, []);

  useEffect(() => {
    animationRef.current?.setPlaying(playing);
  }, [playing]);

  return <canvas ref={canvasRef} data-testid="chat-composer-snow" className="ph-chat-snow" aria-hidden="true" />;
}
