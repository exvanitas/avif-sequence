// Test pictures drawn from shapes, no one's art: a round figure with a dark outline, a gradient body, an
// arm that swings, eyes that blink, a soft shadow at 35% alpha and a glow that ramps from 0 to 60% alpha.
// Straight RGBA, the same bytes everywhere (plain arithmetic, no canvas).

const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));
const smooth = (edge0, edge1, x) => { const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0))); return t * t * (3 - 2 * t); };

/** One picture, i of n, width x height. */
export function shape(i, n, width, height) {
  const px = new Uint8Array(width * height * 4);
  const t = (i / n) * 2 * Math.PI;
  const s = Math.min(width, height);
  const cx = width / 2, headY = height * (0.34 - 0.015 * Math.sin(t)), r = s * 0.17;
  const bodyTop = height * (0.47 - 0.02 * Math.sin(t)), bodyBottom = height * 0.88, bodyHalf = width * 0.17;
  const arm = 0.6 * Math.sin(2 * t), ax = width * 0.64, ay = height * 0.52;
  const ex = ax + Math.sin(arm) * s * 0.16, ey = ay + Math.cos(arm) * s * 0.2;
  const blink = i % Math.max(1, Math.floor(n / 2)) === 1;
  const gx = width * (0.18 + 0.03 * Math.sin(t)), gy = height * 0.28;
  const line = Math.max(1.5, s * 0.006);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let R = 0, G = 0, B = 0, A = 0;
      const over = (r2, g2, b2, a2) => { // straight-alpha "over"
        const a = a2 + A * (1 - a2);
        if (a > 0) { R = (r2 * a2 + R * A * (1 - a2)) / a; G = (g2 * a2 + G * A * (1 - a2)) / a; B = (b2 * a2 + B * A * (1 - a2)) / a; }
        A = a;
      };
      // shadow: a soft ellipse at 35%
      const sd = Math.hypot((x - cx) / (width * 0.25), (y - height * 0.905) / (height * 0.045));
      over(20, 10, 30, 0.35 * (1 - smooth(0.6, 1.3, sd)));
      // body: rounded box with a vertical gradient and an outline
      const bx = Math.max(Math.abs(x - cx) - bodyHalf + s * 0.06, 0), by = Math.max(Math.max(bodyTop - y, y - bodyBottom) + s * 0.06, 0);
      const bd = Math.hypot(bx, by) - s * 0.06;
      if (bd < line) {
        const k = (y - bodyTop) / (bodyBottom - bodyTop);
        const edge = 1 - smooth(-0.7, 0.7, bd - line);
        if (bd > -line) over(30, 25, 45, edge); else over(70 + 60 * k, 110 + 40 * k, 190 - 50 * k, 1);
      }
      // arm: a capsule from (ax, ay) to (ex, ey)
      const vx = ex - ax, vy = ey - ay, u = Math.min(1, Math.max(0, ((x - ax) * vx + (y - ay) * vy) / (vx * vx + vy * vy)));
      const ad = Math.hypot(x - ax - u * vx, y - ay - u * vy), aw = s * 0.035;
      if (ad < aw + line) over(ad < aw ? 240 : 30, ad < aw ? 200 : 25, ad < aw ? 170 : 45, 1 - smooth(aw + line - 0.7, aw + line + 0.7, ad));
      // head with outline
      const hd = Math.hypot(x - cx, y - headY);
      if (hd < r + line) over(hd < r - line ? 245 : 30, hd < r - line ? 210 : 25, hd < r - line ? 180 : 45, 1 - smooth(r + line - 0.7, r + line + 0.7, hd));
      // eyes
      for (const sx of [-1, 1]) {
        const ecx = cx + sx * r * 0.38, ecy = headY + r * 0.15;
        if (blink) { if (Math.abs(y - ecy) < line && Math.abs(x - ecx) < r * 0.12) over(30, 25, 45, 1); }
        else if (Math.hypot((x - ecx) / (r * 0.1), (y - ecy) / (r * 0.15)) < 1) over(40, 90, 160, 1);
      }
      // glow: an alpha ramp from 0 to 60%
      const gd = Math.hypot((x - gx) / (width * 0.1), (y - gy) / (height * 0.1));
      over(255, 220, 90, 0.6 * (1 - smooth(0, 1, gd)));
      const o = 4 * (y * width + x);
      px[o] = clamp(R); px[o + 1] = clamp(G); px[o + 2] = clamp(B); px[o + 3] = clamp(A * 255);
    }
  }
  return px;
}

/** n pictures. */
export const shapes = (n, width, height) => Array.from({ length: n }, (_, i) => shape(i, n, width, height));

const psnr = (mse) => (mse === 0 ? 99 : 10 * Math.log10((255 * 255) / mse));

/** Source against decoded, straight RGBA each: alpha, and colour weighted by alpha (colour under clear
    pixels doesn't show). PSNR in dB and the largest difference out of 255. */
export function compare(src, dec) {
  let ea = 0, ec = 0, maxA = 0, maxC = 0;
  const n = src.length / 4;
  for (let j = 0; j < n; j++) {
    const a0 = src[4 * j + 3], a1 = dec[4 * j + 3], da = a0 - a1;
    ea += da * da; maxA = Math.max(maxA, Math.abs(da));
    for (let k = 0; k < 3; k++) {
      const d = (src[4 * j + k] * a0 - dec[4 * j + k] * a1) / 255;
      ec += d * d; maxC = Math.max(maxC, Math.abs(d));
    }
  }
  return { colourDb: +psnr(ec / (3 * n)).toFixed(2), alphaDb: +psnr(ea / n).toFixed(2), maxColour: Math.round(maxC), maxAlpha: maxA };
}
