/**
 * The cloaked wanderer: a small signed-distance figure ray-marched inside
 * its own bounding box and written into a glyph grid. Same idea as the
 * hourglass renderer, but with a flared coat, shoulders and arms, a head,
 * a wide flat brim with a crown, and two legs that swing when walking.
 * Lit by a warm key light and a cool rim light so it reads against the
 * wall; any yaw works, so it turns smoothly toward where it walks.
 */
import { ASCII_IMAGE_CONFIG, edgeChar, rampChar } from "../asciiImage";
import { makeGrid, type GlyphGrid } from "../grid";

export interface VisitorView {
  /** Eye position, world metres (x right, y depth toward the viewer, z up). */
  eye: [number, number, number];
  /** Screen centre x and horizon y (CSS px) and the focal length (px). Same px space as the output cells. */
  cx: number;
  yh: number;
  F: number;
  cellW: number;
  cellH: number;
}

export interface VisitorPose {
  x: number;
  y: number;
  /** Facing: 0 looks toward the viewer, positive turns to the right. */
  yaw: number;
  /** Walk cycle in [0, 2). */
  phase: number;
  /** 0 idle .. 1 walking. */
  moving: number;
  /** Seconds, for breathing. */
  t: number;
  reduced: boolean;
}

export interface VisitorSprite {
  grid: GlyphGrid;
  /** Top-left cell of the sprite in the caller's cell space. */
  c0: number;
  r0: number;
  cols: number;
  rows: number;
}

const RAMP = ASCII_IMAGE_CONFIG.ramp;
const SPR_W = 1.2, SPR_H = 2.1; // metres covered by the sprite box
const BOUND_R = 1.12; // bounding sphere radius around (x, y, 1.0)

const MAT_COAT = 0, MAT_HAT = 1, MAT_SKIN = 2, MAT_BOOT = 3;
const BASE: [number, number, number][] = [
  [0.42, 0.37, 0.62], // coat: indigo violet
  [0.2, 0.18, 0.3], // hat
  [0.9, 0.78, 0.62], // skin
  [0.18, 0.14, 0.12], // boots
];
let hitMat = MAT_COAT;

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
function sdSphere(x: number, y: number, z: number, r: number) {
  return Math.sqrt(x * x + y * y + z * z) - r;
}
function sdCapsule(px: number, py: number, pz: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, r: number) {
  const pax = px - ax, pay = py - ay, paz = pz - az;
  const bax = bx - ax, bay = by - ay, baz = bz - az;
  const h = clamp((pax * bax + pay * bay + paz * baz) / (bax * bax + bay * bay + baz * baz), 0, 1);
  return Math.sqrt((pax - bax * h) ** 2 + (pay - bay * h) ** 2 + (paz - baz * h) ** 2) - r;
}
/** Truncated cone along y from y0 (radius r0) to y1 (radius r1), rounded. */
function sdCone(px: number, py: number, pz: number, y0: number, r0: number, y1: number, r1: number) {
  const h = y1 - y0;
  const t = clamp((py - y0) / h, 0, 1);
  const r = r0 + (r1 - r0) * t;
  const rad = Math.hypot(px, pz);
  const dr = rad - r;
  const dy = Math.max(y0 - py, py - y1);
  if (dy <= 0) return dr * 0.93; // inside the height range: lateral distance (approximation along the slant)
  return Math.hypot(Math.max(dr, 0), dy);
}
function sdCylinder(px: number, py: number, pz: number, cy: number, hh: number, r: number, round: number) {
  const dx = Math.hypot(px, pz) - r + round;
  const dy = Math.abs(py - cy) - hh + round;
  const ox = dx > 0 ? dx : 0, oy = dy > 0 ? dy : 0;
  return Math.min(Math.max(dx, dy), 0) + Math.hypot(ox, oy) - round;
}

/** Pose-dependent figure parameters, set once per frame. */
const fig = { legSwing: 0, armSwing: 0, sway: 0, bob: 0, breathe: 0 };

function sdFigure(x: number, y: number, z: number) {
  const yb = y - fig.bob;
  // coat: flared cone, swaying at the hem
  const swayK = clamp(1 - yb / 1.05, 0, 1);
  let d = sdCone(x, yb, z - fig.sway * swayK, 0.13, 0.4, 1.05, 0.24);
  hitMat = MAT_COAT;
  // torso and shoulders
  let e = sdCapsule(x, yb, z, 0, 1.0, 0, 0, 1.44 + fig.breathe, 0, 0.19);
  if (e < d) d = e;
  e = sdCapsule(x, yb, z, -0.25, 1.4 + fig.breathe, 0, 0.25, 1.4 + fig.breathe, 0, 0.105);
  if (e < d) d = e;
  // arms swing opposite to the legs
  for (const s of [-1, 1]) {
    e = sdCapsule(x, yb, z, s * 0.27, 1.38, 0, s * 0.3, 0.88, -s * fig.armSwing, 0.055);
    if (e < d) d = e;
    e = sdSphere(x - s * 0.3, yb - 0.86, z + s * fig.armSwing, 0.05);
    if (e < d) {
      d = e;
      hitMat = MAT_SKIN;
    }
  }
  // legs and boots, mostly under the hem
  for (const s of [-1, 1]) {
    const fz = s * fig.legSwing;
    e = sdCapsule(x, yb, z, s * 0.09, 0.9, 0, s * 0.09, 0.06, fz, 0.068);
    if (e < d) {
      d = e;
      hitMat = MAT_BOOT;
    }
    e = sdCapsule(x, yb, z, s * 0.09, 0.045, fz - 0.02, s * 0.09, 0.045, fz + 0.14, 0.05);
    if (e < d) {
      d = e;
      hitMat = MAT_BOOT;
    }
  }
  // head
  e = sdSphere(x, yb - 1.62 - fig.breathe, z - 0.02, 0.12);
  if (e < d) {
    d = e;
    hitMat = MAT_SKIN;
  }
  // hat: wide flat brim, crown on top
  const hy = 1.745 + fig.breathe;
  e = sdCylinder(x, yb, z, hy, 0.02, 0.44, 0.01);
  if (e < d) {
    d = e;
    hitMat = MAT_HAT;
  }
  e = sdCylinder(x, yb, z, hy + 0.1, 0.095, 0.15, 0.03);
  if (e < d) {
    d = e;
    hitMat = MAT_HAT;
  }
  return d;
}

export function createVisitor() {
  let grid = makeGrid(1, 1);
  let lum = new Float32Array(1);
  let col = new Float32Array(3);

  function render(view: VisitorView, pose: VisitorPose): VisitorSprite {
    const { eye, cx, yh, F, cellW, cellH } = view;
    const depth = eye[1] - pose.y;
    const k = F / depth;
    const cols = Math.ceil((SPR_W * k) / cellW), rows = Math.ceil((SPR_H * k) / cellH);
    // sprite box: centred on x, feet at the floor point
    const sxc = cx + ((pose.x - eye[0]) * F) / depth;
    const syf = yh - ((0 - eye[2]) * F) / depth;
    const c0 = Math.round((sxc - (cols * cellW) / 2) / cellW), r0 = Math.round((syf - rows * cellH + 0.08 * k) / cellH);
    if (grid.cols !== cols || grid.rows !== rows) {
      grid = makeGrid(cols, rows);
      lum = new Float32Array(cols * rows);
      col = new Float32Array(cols * rows * 3);
    }

    // pose
    const ph = pose.phase * Math.PI;
    fig.legSwing = 0.2 * Math.sin(ph) * pose.moving;
    fig.armSwing = 0.14 * Math.sin(ph) * pose.moving;
    fig.sway = 0.035 * Math.sin(ph) * pose.moving;
    fig.bob = 0.025 * Math.abs(Math.sin(ph)) * pose.moving;
    fig.breathe = pose.reduced ? 0 : 0.012 * Math.sin(pose.t * 2.1) * (1 - pose.moving);
    const cy = Math.cos(pose.yaw), sy = Math.sin(pose.yaw);

    // lights (world): warm key from the upper left front, cool rim from behind right
    const key = norm([-0.45, 0.55, 0.7]);
    const rim = norm([0.6, -0.7, 0.3]);
    // into local space: local x = dx*cy - dy*sy ; local z = dx*sy + dy*cy ; local y = dz
    const toLocal = (v: number[]) => [v[0] * cy - v[1] * sy, v[2], v[0] * sy + v[1] * cy];
    const kl = toLocal(key), rl = toLocal(rim);

    const n = cols * rows;
    lum.fill(0);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const px = (c0 + c + 0.5) * cellW, py = (r0 + r + 0.5) * cellH;
        // world ray
        let dx = (px - cx) / F, dy = -1, dz = (yh - py) / F;
        const il = 1 / Math.hypot(dx, dy, dz);
        dx *= il; dy *= il; dz *= il;
        // bounding sphere around the figure's middle
        const ox = eye[0] - pose.x, oy = eye[1] - pose.y, oz = eye[2];
        const sz = oz - 1.0;
        const b = ox * dx + oy * dy + sz * dz;
        const cc = ox * ox + oy * oy + sz * sz - BOUND_R * BOUND_R;
        const disc = b * b - cc;
        if (disc < 0) continue;
        let t = -b - Math.sqrt(disc);
        const tEnd = -b + Math.sqrt(disc);
        // local ray, origin at the feet
        const lox = ox * cy - oy * sy, loy = oz, loz = ox * sy + oy * cy;
        const ldx = dx * cy - dy * sy, ldy = dz, ldz = dx * sy + dy * cy;
        let hit = false;
        for (let s = 0; s < 48 && t < tEnd; s++) {
          const d = sdFigure(lox + ldx * t, loy + ldy * t, loz + ldz * t);
          if (d < 0.0035) {
            hit = true;
            break;
          }
          t += Math.max(d * 0.9, 0.002);
        }
        if (!hit) continue;
        const mat = hitMat;
        const hx = lox + ldx * t, hy = loy + ldy * t, hz = loz + ldz * t;
        const E = 0.004;
        const nx = sdFigure(hx + E, hy, hz) - sdFigure(hx - E, hy, hz);
        const ny = sdFigure(hx, hy + E, hz) - sdFigure(hx, hy - E, hz);
        const nz = sdFigure(hx, hy, hz + E) - sdFigure(hx, hy, hz - E);
        const nl = 1 / (Math.hypot(nx, ny, nz) || 1);
        const Nx = nx * nl, Ny = ny * nl, Nz = nz * nl;
        const base = BASE[mat];
        const kd = Math.max(0, Nx * kl[0] + Ny * kl[1] + Nz * kl[2]);
        const rd = Math.max(0, Nx * rl[0] + Ny * rl[1] + Nz * rl[2]);
        const facing = Math.max(0, -(Nx * ldx + Ny * ldy + Nz * ldz));
        const fres = Math.pow(1 - facing, 3);
        const i = r * cols + c;
        // ambient slate + warm key + cool rim (rim strongest at grazing angles)
        col[i * 3] = base[0] * (0.2 * 0.6 + kd * 1.05) + rd * fres * 0.5 * 0.55 + fres * 0.08;
        col[i * 3 + 1] = base[1] * (0.2 * 0.65 + kd * 0.86) + rd * fres * 0.5 * 0.72 + fres * 0.1;
        col[i * 3 + 2] = base[2] * (0.2 * 0.9 + kd * 0.6) + rd * fres * 0.5 * 1.0 + fres * 0.14;
        lum[i] = 0.2126 * col[i * 3] + 0.7152 * col[i * 3 + 1] + 0.0722 * col[i * 3 + 2];
      }
    }
    // glyphs: dense ramp on luminance, Sobel outlines where the silhouette turns
    const L = (c: number, r: number) => lum[clamp(r, 0, rows - 1) * cols + clamp(c, 0, cols - 1)];
    for (let i = 0; i < n; i++) {
      const r = (i / cols) | 0, c = i - r * cols;
      const l = lum[i];
      if (l <= 0) {
        grid.ch[i] = 0;
        continue;
      }
      const gx = -L(c - 1, r - 1) - 2 * L(c - 1, r) - L(c - 1, r + 1) + L(c + 1, r - 1) + 2 * L(c + 1, r) + L(c + 1, r + 1);
      const gy = -L(c - 1, r - 1) - 2 * L(c, r - 1) - L(c + 1, r - 1) + L(c - 1, r + 1) + 2 * L(c, r + 1) + L(c + 1, r + 1);
      const mag = Math.hypot(gx, gy) / 4;
      const edge = mag > 0.3;
      const g = edge ? edgeChar(gx, gy) : rampChar(RAMP, clamp(0.12 + l * 1.5, 0, 1));
      grid.ch[i] = g.charCodeAt(0);
      const boost = edge ? 1.6 : 1.35;
      const R = clamp(Math.round(col[i * 3] * 255 * boost + 30), 0, 255);
      const G = clamp(Math.round(col[i * 3 + 1] * 255 * boost + 30), 0, 255);
      const B = clamp(Math.round(col[i * 3 + 2] * 255 * boost + 36), 0, 255);
      grid.fg[i] = (R << 16) | (G << 8) | B;
    }
    return { grid, c0, r0, cols, rows };
  }

  return { render };
}

function norm(v: number[]) {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}
