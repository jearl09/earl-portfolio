/* ==========================================================================
   museum/museum.ts — an explorable ASCII museum. Plain TypeScript, no 3D
   library, no dependencies.

   Pipeline per frame:
     1. The room (floor, walls, exhibit bases, the visitor) is a list of
        flat-shaded 3D quads, projected by a fixed 3/4 camera and painted
        into a small offscreen canvas: one cell of the character grid is
        `supersample` × `supersample` pixels there.
     2. That canvas is read back once and each cell becomes a character:
        brightness picks a glyph from the ramp, Sobel edges become strokes,
        the cell keeps the averaged colour.
     3. The grid is drawn with drawGrid().

   The React wrapper is components/Museum.tsx. The layout is data: map.ts.
   ========================================================================== */

import { createAsciiImageCore, edgeChar, rampChar, type AsciiImageCore } from "../asciiImage";
import { createBlackHoleCore, type BlackHoleCore } from "../blackhole";
import { drawGrid, makeGrid, measureAdvance, monoFamily, rgb, sizeGrid, type GlyphGrid } from "../grid";
import { createHourglassCore, type HourglassCore } from "../hourglass";
import { createMeadowCore, type MeadowCore } from "../meadow";
import { createWingsCore, type WingsCore } from "../wings";
import { CASE_GLASS_H, MUSEUM_MAP, PLANTER_GROWTH, footprint, type Exhibit, type MuseumMap } from "./map";

export const MUSEUM_CONFIG = {
  // Character cell width in CSS px; cell height follows the font's advance.
  cellWidth: 7,
  cellWidthMobile: 8.5,
  // Cell width the exhibits themselves are drawn at (they bypass the ASCII pass).
  exhibitCellWidth: 3.4,
  exhibitCellWidthMobile: 4.2,
  // Photo for the portrait exhibit.
  portraitSrc: "/about-photo.jpeg",
  // Offscreen pixels per cell side. 2 gives a little anti-aliasing for the edge pass.
  supersample: 2,
  // Density ramp, dark → bright.
  ramp: " .'`^,:;Il!i~+_-?][}{1)(|/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$",
  // Cells darker than this stay empty; Sobel magnitude above this uses a stroke glyph.
  darkThreshold: 0.045,
  edgeThreshold: 0.26,
  // Camera: vertical field of view in degrees and the eye's offset from the
  // point it looks at (metres back toward the entrance, metres up).
  fov: 38,
  camBack: 11,
  camUp: 12.5,
  // How quickly the camera settles on the visitor (per second). Reduced motion snaps.
  cameraEase: 5,
  // Visitor movement: acceleration and top speed in m/s, friction per second, body radius.
  accel: 26,
  maxSpeed: 3.6,
  friction: 11,
  playerRadius: 0.32,
  // Frame-rate cap. The ASCII pass is CPU work; 30 keeps laptops cool.
  maxFps: 30,
  maxDpr: 2,
  fontFamily: null as string | null,
};

export type MuseumConfig = typeof MUSEUM_CONFIG;

export type Facing = "n" | "s" | "e" | "w";

export interface MuseumState {
  /** Visitor position in metres and facing. */
  x: number;
  y: number;
  facing: Facing;
  moving: boolean;
  /** The exhibit the visitor stands near, if any. */
  near: Exhibit | null;
}

export interface MuseumOptions extends Partial<MuseumConfig> {
  map?: MuseumMap;
  /** Called at most once per frame when position, facing or the nearby exhibit changes. */
  onState?: (s: MuseumState) => void;
}

export interface MuseumHandle {
  dispose(): void;
  /** Start or stop reading the keyboard. */
  setFocused(on: boolean): void;
  /** Touch / on-screen controls: a direction in [-1, 1]² held until cleared. */
  setAxis(x: number, y: number): void;
  /** Walk to a point (metres); cleared by any key or axis input. */
  walkTo(x: number, y: number): void;
  /** The exhibit drawn under a canvas point (CSS px), if any. */
  exhibitAt(px: number, py: number): Exhibit | null;
  /** Floor point under a canvas point (CSS px), or null above the horizon. */
  floorAt(px: number, py: number): { x: number; y: number } | null;
  readonly state: MuseumState;
}

type V3 = [number, number, number];
type Quad = { pts: V3[]; color: number; emissive?: number; owner?: Exhibit };
type Rect = { x0: number; y0: number; x1: number; y1: number };

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);

/* ---------- colours (0xRRGGBB) ---------- */
const FLOOR_A = 0x262320;
const FLOOR_B = 0x201e1c;
const WALL = 0x3a3c44;
const WALL_HI = 0x5c6070;
const WALL_TOP = 0x6a6e7c;
const BASEBOARD = 0x2c2d33;
const PEDESTAL = 0x6e6a62;
const PEDESTAL_TOP = 0x8d887e;
const GLASS = 0x7f93a6;
const PLANTER = 0x4a4a3a;
const PLANTER_TOP = 0x3a4a2e;
const FRAME = 0x9a8c6a;
const CANVAS = 0x2a2724;
const PARTITION_T = 0.35;
const SPOT = 0x6a5636;
const DOOR = 0x050505;
const DOOR_GLOW = 0xff7a1a;
const CLOAK = 0x6a6080;
const CLOAK_LIGHT = 0x9288a8;
const HAT = 0x3c3748;
const HAT_LIGHT = 0x5e5876;
const FACE = 0xd9c6a8;

function mixRgb(a: number, b: number, t: number) {
  const m = (x: number, y: number) => x + (y - x) * t;
  return rgb(m((a >> 16) & 255, (b >> 16) & 255), m((a >> 8) & 255, (b >> 8) & 255), m(a & 255, b & 255));
}

/** Scale a packed colour. */
function shade(c: number, k: number) {
  return rgb(((c >> 16) & 255) * k, ((c >> 8) & 255) * k, (c & 255) * k);
}

export function createMuseum(canvas: HTMLCanvasElement, options: MuseumOptions = {}): MuseumHandle {
  const cfg = { ...MUSEUM_CONFIG, ...options };
  const map = options.map ?? MUSEUM_MAP;
  const ctx = canvas.getContext("2d", { alpha: true });
  const off = document.createElement("canvas");
  const octx = off.getContext("2d", { willReadFrequently: true });
  const noop: MuseumHandle = { dispose() {}, setFocused() {}, setAxis() {}, walkTo() {}, exhibitAt: () => null, floorAt: () => null, state: { x: 0, y: 0, facing: "n", moving: false, near: null } };
  if (!ctx || !octx) return noop;

  const parent = canvas.parentElement ?? canvas;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const K = cfg.supersample;

  let W = 0, Hh = 0, dpr = 1, cols = 0, rows = 0, cellW = 7, cellH = 11, font = "";
  let grid = makeGrid(0, 0);
  let lum = new Float32Array(0);
  let raf = 0, lastNow = 0, start = 0, intersecting = true, disposed = false, resizeTimer = 0, focused = false;

  /* ---- visitor ---- */
  const state: MuseumState = { x: map.spawn.x, y: map.spawn.y, facing: "n", moving: false, near: null };
  let vx = 0, vy = 0;
  let walkPhase = 0;
  const keys = new Set<string>();
  const axis = { x: 0, y: 0 };
  let goal: { x: number; y: number } | null = null;

  /* ---- camera ---- */
  const cam = { x: state.x, y: state.y };
  let camInit = false;
  const eye: V3 = [0, 0, 0];
  let fwd: V3 = [0, 1, 0], right: V3 = [1, 0, 0], up: V3 = [0, 0, 1];
  let F = 1; // focal length in CSS px
  const light: V3 = norm([-0.35, -0.45, 0.82]);

  const family = () => monoFamily(cfg.fontFamily);

  function layout() {
    const rect = parent.getBoundingClientRect();
    W = Math.max(1, Math.round(rect.width));
    Hh = Math.max(1, Math.round(rect.height));
    dpr = Math.min(window.devicePixelRatio || 1, cfg.maxDpr);
    const advance = measureAdvance(ctx!, family());
    const target = window.innerWidth < 768 ? cfg.cellWidthMobile : cfg.cellWidth;
    cols = Math.max(1, Math.floor(W / target));
    cellW = W / cols;
    const fs = cellW / advance;
    rows = Math.max(1, Math.floor(Hh / fs));
    cellH = Hh / rows;
    font = `${fs.toFixed(2)}px ${family()}`;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(Hh * dpr);
    canvas.style.width = `${W}px`;
    canvas.style.height = `${Hh}px`;
    off.width = cols * K;
    off.height = rows * K;
    grid = sizeGrid(grid, cols, rows);
    lum = new Float32Array(cols * rows);
    F = Hh / 2 / Math.tan((cfg.fov * Math.PI) / 360);
    layoutExhibits(advance);
  }

  /* ---- maths ---- */
  function norm(v: V3): V3 {
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  }
  function cross(a: V3, b: V3): V3 {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  }
  function dot(a: V3, b: V3) {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  }

  function setCamera() {
    const tx = cam.x, ty = cam.y;
    eye[0] = tx;
    eye[1] = ty + cfg.camBack;
    eye[2] = cfg.camUp;
    fwd = norm([0, ty - eye[1], 0.9 - eye[2]]);
    right = norm(cross([0, 0, 1], fwd)); // +x on screen-right
    up = cross(fwd, right);
  }

  const P = new Float64Array(3);
  /** World → screen (CSS px). Returns false when the point is behind the eye. */
  function project(p: V3) {
    const dx = p[0] - eye[0], dy = p[1] - eye[1], dz = p[2] - eye[2];
    const z = dx * fwd[0] + dy * fwd[1] + dz * fwd[2];
    if (z < 0.05) return false;
    const x = dx * right[0] + dy * right[1] + dz * right[2];
    const y = dx * up[0] + dy * up[1] + dz * up[2];
    P[0] = W / 2 + (x / z) * F;
    P[1] = Hh / 2 - (y / z) * F;
    P[2] = z;
    return true;
  }

  /* ---- scene ---- */
  const quads: Quad[] = [];
  let owner: Exhibit | undefined;
  function quad(a: V3, b: V3, c: V3, d: V3, color: number, emissive = 0) {
    quads.push({ pts: [a, b, c, d], color, emissive, owner });
  }
  /** Screen bounding box of each exhibit's quads, refreshed every frame for hit-testing. */
  const rects = new Map<Exhibit, Rect>();
  /** Axis-aligned box on the floor: top face plus the three faces the camera can see. */
  function box(x0: number, y0: number, x1: number, y1: number, z0: number, z1: number, side: number, top: number) {
    quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], top);
    quad([x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1], side); // front (toward the entrance)
    if (cam.x > x1) quad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1], side);
    if (cam.x < x0) quad([x0, y0, z0], [x0, y1, z0], [x0, y1, z1], [x0, y0, z1], side);
  }

  function buildStatic() {
    const { w, h, wallH } = map.room;
    // floor tiles, 1 m, two tones with a thin dark seam
    for (let ty = 0; ty < h; ty++) {
      for (let tx = 0; tx < w; tx++) {
        const c = (tx + ty) & 1 ? FLOOR_A : FLOOR_B;
        quad([tx, ty, 0], [tx + 1, ty, 0], [tx + 1, ty + 1, 0], [tx, ty + 1, 0], c);
      }
    }
    // walls: back (north) and the two sides, with a lighter cap and a baseboard
    const T = 0.3;
    const BANDS = 14;
    const bandColor = (k: number) => mixRgb(WALL, WALL_HI, k / (BANDS - 1));
    for (let k = 0; k < BANDS; k++) {
      const z0 = (k / BANDS) * wallH, z1 = ((k + 1) / BANDS) * wallH;
      quad([0, 0, z0], [w, 0, z0], [w, 0, z1], [0, 0, z1], bandColor(k));
      quad([0, 0, z0], [0, h, z0], [0, h, z1], [0, 0, z1], bandColor(k));
      quad([w, 0, z0], [w, h, z0], [w, h, z1], [w, 0, z1], bandColor(k));
    }
    quad([0, -T, wallH], [w, -T, wallH], [w, 0, wallH], [0, 0, wallH], WALL_TOP);
    quad([-T, 0, wallH], [0, 0, wallH], [0, h, wallH], [-T, h, wallH], WALL_TOP);
    quad([w, 0, wallH], [w + T, 0, wallH], [w + T, h, wallH], [w, h, wallH], WALL_TOP);
    quad([0, 0.01, 0], [w, 0.01, 0], [w, 0.01, 0.25], [0, 0.01, 0.25], BASEBOARD);
    quad([0.01, 0, 0], [0.01, h, 0], [0.01, h, 0.25], [0.01, 0, 0.25], BASEBOARD);
    quad([w - 0.01, 0, 0], [w - 0.01, h, 0], [w - 0.01, h, 0.25], [w - 0.01, 0, 0.25], BASEBOARD);
    // front rail: a low kerb so the entrance edge reads
    quad([0, h, 0], [w, h, 0], [w, h, 0.18], [0, h, 0.18], BASEBOARD);
    quad([0, h, 0.18], [w, h, 0.18], [w, h + 0.2, 0.18], [0, h + 0.2, 0.18], WALL_TOP);

    for (const e of map.exhibits) {
      owner = e;
      buildExhibit(e);
    }
    owner = undefined;
  }

  /** Placeholder geometry for each exhibit; phase 3 composites the real pieces over these. */
  function buildExhibit(e: Exhibit) {
    const z0 = e.z0 ?? 0;
    if (e.kind === "case") {
      box(e.x, e.y, e.x + e.w, e.y + e.h, 0, e.z, PEDESTAL, PEDESTAL_TOP);
      // glass: a translucent-looking lighter box on top, drawn as thin edges
      const g = 0.06, zt = e.z + CASE_GLASS_H;
      for (const [a, b] of [
        [[e.x, e.y], [e.x + e.w, e.y]],
        [[e.x + e.w, e.y], [e.x + e.w, e.y + e.h]],
        [[e.x + e.w, e.y + e.h], [e.x, e.y + e.h]],
        [[e.x, e.y + e.h], [e.x, e.y]],
      ] as [number, number][][]) {
        quad([a[0], a[1], e.z], [b[0], b[1], e.z], [b[0], b[1], e.z + g], [a[0], a[1], e.z + g], GLASS, 0.3);
        quad([a[0], a[1], zt - g], [b[0], b[1], zt - g], [b[0], b[1], zt], [a[0], a[1], zt], GLASS, 0.3);
      }
      for (const [px, py] of [
        [e.x, e.y],
        [e.x + e.w, e.y],
        [e.x + e.w, e.y + e.h],
        [e.x, e.y + e.h],
      ]) {
        quad([px - g / 2, py, e.z], [px + g / 2, py, e.z], [px + g / 2, py, zt], [px - g / 2, py, zt], GLASS, 0.3);
      }
    } else if (e.kind === "planter") {
      box(e.x, e.y, e.x + e.w, e.y + e.h, 0, e.z, PLANTER, PLANTER_TOP);
    } else if (e.kind === "door") {
      // a dark opening in the back wall with a faint warm rim
      const r = 0.12, yy = 0.02;
      quad([e.x, yy, z0], [e.x + e.w, yy, z0], [e.x + e.w, yy, e.z], [e.x, yy, e.z], DOOR, 1);
      quad([e.x - r, yy, z0], [e.x, yy, z0], [e.x, yy, e.z + r], [e.x - r, yy, e.z + r], DOOR_GLOW, 0.5);
      quad([e.x + e.w, yy, z0], [e.x + e.w + r, yy, z0], [e.x + e.w + r, yy, e.z + r], [e.x + e.w, yy, e.z + r], DOOR_GLOW, 0.5);
      quad([e.x, yy, e.z], [e.x + e.w, yy, e.z], [e.x + e.w, yy, e.z + r], [e.x, yy, e.z + r], DOOR_GLOW, 0.5);
    } else if (e.kind === "wall") {
      const fr = 0.18;
      if (e.wall === "west" || e.wall === "east") {
        // side walls are nearly edge-on to the camera, so these pieces hang on a
        // partition wall that juts into the room and faces the entrance
        const [p0, p1] = panelEnds(e);
        const px0 = Math.min(p0[0], p1[0]) - 0.3, px1 = Math.max(p0[0], p1[0]) + 0.3;
        box(e.wall === "west" ? 0 : px0, e.y - PARTITION_T, e.wall === "west" ? px1 : map.room.w, e.y, 0, map.room.wallH - 0.2, WALL_HI, WALL_TOP);
        const dx = p1[0] - p0[0], dy = p1[1] - p0[1];
        const l = Math.hypot(dx, dy) || 1;
        const ux = dx / l, uy = dy / l;
        const A: V3 = [p0[0] - ux * fr, p0[1] - uy * fr, z0 - fr];
        const B: V3 = [p1[0] + ux * fr, p1[1] + uy * fr, z0 - fr];
        quad(A, B, [B[0], B[1], e.z + fr], [A[0], A[1], e.z + fr], FRAME);
        const nx = -uy * 0.02, ny = ux * 0.02; // nudge the canvas off the frame toward the room
        const sgn = e.wall === "west" ? 1 : -1;
        quad([p0[0] + nx * sgn, p0[1] + ny * sgn, z0], [p1[0] + nx * sgn, p1[1] + ny * sgn, z0], [p1[0] + nx * sgn, p1[1] + ny * sgn, e.z], [p0[0] + nx * sgn, p0[1] + ny * sgn, e.z], CANVAS);
        // a warm pool of light on the floor in front of the panel
        const mx = (p0[0] + p1[0]) / 2, my = (p0[1] + p1[1]) / 2;
        const px = -uy * sgn, py = ux * sgn; // panel normal into the room
        const R = 2.2;
        quad([p0[0], p0[1], 0.002], [p1[0], p1[1], 0.002], [mx + px * R + ux * 1.6, my + py * R + uy * 1.6, 0.002], [mx + px * R - ux * 1.6, my + py * R - uy * 1.6, 0.002], SPOT, 0.45);
      } else {
        quad([e.x - fr, 0.02, z0 - fr], [e.x + e.w + fr, 0.02, z0 - fr], [e.x + e.w + fr, 0.02, e.z + fr], [e.x - fr, 0.02, e.z + fr], FRAME);
        quad([e.x, 0.03, z0], [e.x + e.w, 0.03, z0], [e.x + e.w, 0.03, e.z], [e.x, 0.03, e.z], CANVAS);
      }
    }
  }

  /** Ends of a side panel on the floor plane. Side pieces hang on a short
      partition that juts out from the wall, so they face the entrance squarely. */
  function panelEnds(e: Exhibit): [V3, V3] {
    if (e.wall === "west") return [[0.3, e.y, 0], [0.3 + e.w, e.y, 0]];
    const x = map.room.w - 0.3;
    return [[x, e.y, 0], [x - e.w, e.y, 0]];
  }

  /* ---- the visitor: a cloaked figure in a wide-brimmed hat ---- */
  function buildVisitor(t: number) {
    const { x, y, facing, moving } = state;
    const breathe = reducedMotion.matches ? 0 : 0.012 * Math.sin(t * 2.1);
    const frame = moving ? walkPhase : 0; // 0..4 cycle
    const bob = moving ? 0.035 * Math.abs(Math.sin(frame * Math.PI)) : 0;
    const sway = moving ? 0.05 * Math.sin(frame * Math.PI) : 0;
    const r = right; // billboard axis across the screen
    const hw = 0.42 * (1 + breathe); // cloak half-width at the hem
    const sw = 0.25; // shoulder half-width
    const zH = 1.95 + bob; // head height
    const zS = 1.55 + bob; // shoulders
    const at = (ox: number, z: number): V3 => [x + r[0] * ox, y + r[1] * ox, z];
    // feet: two dark pads alternating out from the hem when walking
    if (moving) {
      const step = 0.16 * Math.sin(frame * Math.PI);
      const f = facing === "e" ? 1 : facing === "w" ? -1 : 0;
      const g = facing === "s" ? 1 : facing === "n" ? -1 : 0;
      quad([x + 0.1 + f * step - 0.07, y + g * step - 0.06, 0.02], [x + 0.1 + f * step + 0.07, y + g * step - 0.06, 0.02], [x + 0.1 + f * step + 0.07, y + g * step + 0.06, 0.02], [x + 0.1 + f * step - 0.07, y + g * step + 0.06, 0.02], HAT);
      quad([x - 0.1 - f * step - 0.07, y - g * step - 0.06, 0.02], [x - 0.1 - f * step + 0.07, y - g * step - 0.06, 0.02], [x - 0.1 - f * step + 0.07, y - g * step + 0.06, 0.02], [x - 0.1 - f * step - 0.07, y - g * step + 0.06, 0.02], HAT);
    }
    // cloak: a trapezoid from the hem to the shoulders, lit side toward the light
    quad(at(-hw + sway, 0.03), at(hw + sway, 0.03), at(sw, zS), at(-sw, zS), CLOAK, 0.1);
    quad(at(-hw + sway, 0.03), at(-hw * 0.3 + sway, 0.03), at(-sw * 0.3, zS), at(-sw, zS), CLOAK_LIGHT, 0.1);
    // collar and the face under the brim: visible when facing the entrance, half when sideways
    const faceK = facing === "s" ? 1 : facing === "n" ? 0 : 0.5;
    if (faceK > 0) {
      const fx = facing === "e" ? 0.06 : facing === "w" ? -0.06 : 0;
      quad(at(fx - 0.11 * faceK, zS + 0.06), at(fx + 0.11 * faceK, zS + 0.06), at(fx + 0.11 * faceK, zH - 0.05), at(fx - 0.11 * faceK, zH - 0.05), FACE, 0.35);
    } else {
      quad(at(-0.12, zS + 0.06), at(0.12, zS + 0.06), at(0.12, zH - 0.05), at(-0.12, zH - 0.05), HAT, 0.1);
    }
    // hat: a wide flat brim (a 10-gon on the floor plane at head height) and a crown
    const bx = facing === "e" ? 0.05 : facing === "w" ? -0.05 : 0;
    const by = facing === "s" ? 0.06 : facing === "n" ? -0.06 : 0;
    const R = 0.56;
    const ring: V3[] = [];
    for (let k = 0; k < 10; k++) {
      const a = (k / 10) * Math.PI * 2;
      ring.push([x + bx + Math.cos(a) * R, y + by + Math.sin(a) * R * 0.95, zH + 0.02 + Math.sin(a) * 0.03]);
    }
    for (let k = 0; k < 10; k++) {
      const n = (k + 1) % 10;
      quad([x + bx, y + by, zH + 0.02], ring[k], ring[n], ring[n], k < 5 ? HAT_LIGHT : HAT, 0.1);
    }
    box(x + bx - 0.2, y + by - 0.19, x + bx + 0.2, y + by + 0.19, zH + 0.02, zH + 0.38, HAT, HAT_LIGHT);
  }

  /* ---- the exhibits themselves: rendered by their own cores into fixed grids,
          drawn crisply over the room at the projected rect of their surface ---- */
  interface Mounted {
    e: Exhibit;
    grid: GlyphGrid;
    cols: number;
    rows: number;
    /** World corners of the display surface: bottom-left, bottom-right, top-right, top-left. */
    surface: V3[];
    render(t: number, now: number, dt: number): void;
  }
  const mounted: Mounted[] = [];
  let exCellW = 3.4, exCellH = 5.5, exFont = "";
  let hourglass: HourglassCore | null = null, hourSpin = 0;
  let meadow: MeadowCore | null = null;
  let wings: WingsCore | null = null;
  let portrait: AsciiImageCore | null = null, portraitShown = false, lastRipple = 0;
  let hole: BlackHoleCore | null = null;

  function surfaceOf(e: Exhibit): V3[] {
    const z0 = e.z0 ?? 0;
    if (e.kind === "case") {
      const yc = e.y + e.h * 0.5;
      return [[e.x + 0.15, yc, e.z + 0.05], [e.x + e.w - 0.15, yc, e.z + 0.05], [e.x + e.w - 0.15, yc, e.z + CASE_GLASS_H - 0.1], [e.x + 0.15, yc, e.z + CASE_GLASS_H - 0.1]];
    }
    if (e.kind === "planter") {
      const yc = e.y + e.h * 0.45;
      return [[e.x + 0.1, yc, e.z - 0.35], [e.x + e.w - 0.1, yc, e.z - 0.35], [e.x + e.w - 0.1, yc, e.z + PLANTER_GROWTH], [e.x + 0.1, yc, e.z + PLANTER_GROWTH]];
    }
    if (e.kind === "door") return [[e.x, 0.02, z0], [e.x + e.w, 0.02, z0], [e.x + e.w, 0.02, e.z], [e.x, 0.02, e.z]];
    const [p0, p1] = panelEnds(e);
    const sgn = e.wall === "west" ? 1 : -1;
    const dx = p1[0] - p0[0], dy = p1[1] - p0[1], l = Math.hypot(dx, dy) || 1;
    const nx = (-dy / l) * 0.04 * sgn, ny = (dx / l) * 0.04 * sgn;
    return [[p0[0] + nx, p0[1] + ny, z0], [p1[0] + nx, p1[1] + ny, z0], [p1[0] + nx, p1[1] + ny, e.z], [p0[0] + nx, p0[1] + ny, e.z]];
  }

  function layoutExhibits(advance: number) {
    exCellW = window.innerWidth < 768 ? cfg.exhibitCellWidthMobile : cfg.exhibitCellWidth;
    const fs = exCellW / advance;
    exCellH = fs;
    exFont = `${fs.toFixed(2)}px ${family()}`;
    // nominal pixels per metre where the visitor stands; grids are sized once and scaled when drawn
    const ppm = F / Math.hypot(cfg.camBack, cfg.camUp - 1);
    mounted.length = 0;
    for (const e of map.exhibits) {
      const surface = surfaceOf(e);
      const wm = Math.hypot(surface[1][0] - surface[0][0], surface[1][1] - surface[0][1]);
      const hm = surface[3][2] - surface[0][2];
      const cols = Math.max(8, Math.round((wm * ppm) / exCellW));
      const rows = Math.max(6, Math.round((hm * ppm) / exCellH));
      const grid = makeGrid(cols, rows);
      const m: Mounted = { e, grid, cols, rows, surface, render: () => {} };
      if (e.id === "hourglass") {
        hourglass ??= createHourglassCore({ particleCount: 90 });
        hourglass.resize(cols, rows, exCellW, exCellH);
        hourglass.setColors(0xfafafa, 0xff6a00, 0x0c0c0c);
        m.render = (t, now, dt) => {
          const reduced = reducedMotion.matches;
          if (!reduced) hourSpin += dt * 0.5;
          hourglass!.render(grid, Date.now(), t, hourSpin, reduced);
        };
      } else if (e.id === "meadow") {
        meadow ??= createMeadowCore({ horizon: 0.3, starDensity: 0, bladesRange: [140, 260], flowersRange: [26, 40] });
        meadow.resize(cols, rows, exCellW, exCellH, 0.62);
        m.render = (t) => {
          // flowers lean away from the visitor when they stand at the planter
          if (state.near === e) {
            const u = clamp((state.x - e.x) / e.w, 0, 1);
            meadow!.setRepel(u * cols * exCellW, 0, cols * exCellW * 0.2);
          } else meadow!.setRepel(0, 0, 0);
          meadow!.render(grid, t, reducedMotion.matches);
        };
      } else if (e.id === "wings") {
        wings ??= createWingsCore({ mounted: true, grain: 0.2 });
        wings.resize(cols, rows, exCellW, exCellH);
        wings.load().then(() => schedule()).catch(() => {});
        m.render = (t) => wings!.render(grid, t, reducedMotion.matches);
      } else if (e.id === "portrait") {
        portrait ??= createAsciiImageCore(cfg.portraitSrc, { cellWidth: exCellW, zoom: 1.15 });
        portrait.resize(cols, rows, exCellW, exCellH);
        portrait.load().then(() => schedule()).catch(() => {});
        m.render = (_t, now) => {
          if (!portraitShown) {
            if (state.near !== e) {
              grid.ch.fill(0);
              return;
            }
            portraitShown = true;
            if (!reducedMotion.matches) portrait!.startIntro(now);
          }
          // standing close: a ripple of scrambled characters that settles back
          if (state.near === e && !state.moving && !reducedMotion.matches && now - lastRipple > 900) {
            lastRipple = now;
            portrait!.ripple(cols * exCellW * (0.3 + 0.4 * Math.random()), rows * exCellH * (0.3 + 0.4 * Math.random()), cols * exCellW * 0.22, now);
          }
          portrait!.render(grid, now);
        };
      } else if (e.id === "blackhole") {
        hole ??= createBlackHoleCore({ holeSize: 0.22, starDensity: 0.035, parallax: 0, flicker: 0.4 });
        hole.resize(cols, rows, exCellW, exCellH, false);
        m.render = (t) => hole!.render(grid, reducedMotion.matches ? 1.5 : t, 0, 0);
      }
      mounted.push(m);
    }
  }

  const corner = new Float64Array(8);
  /** Draw every on-screen exhibit over the room. */
  function drawExhibits(t: number, now: number, dt: number) {
    const c = ctx!;
    for (const m of mounted) {
      let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9, ok = true;
      for (let k = 0; k < 4; k++) {
        if (!project(m.surface[k])) {
          ok = false;
          break;
        }
        corner[k * 2] = P[0];
        corner[k * 2 + 1] = P[1];
        if (P[0] < x0) x0 = P[0];
        if (P[0] > x1) x1 = P[0];
        if (P[1] < y0) y0 = P[1];
        if (P[1] > y1) y1 = P[1];
      }
      if (!ok || x1 < 0 || y1 < 0 || x0 > W || y0 > Hh) continue;
      m.render(t, now, dt);
      const gw = m.cols * exCellW, gh = m.rows * exCellH;
      const sx = (x1 - x0) / gw, sy = (y1 - y0) / gh;
      c.setTransform(dpr * sx, 0, 0, dpr * sy, x0 * dpr, y0 * dpr);
      c.fillStyle = "#0c0c0c";
      c.fillRect(0, 0, gw, gh);
      drawGrid(c, m.grid, { cellW: exCellW, cellH: exCellH, font: exFont, gap: 4, quant: 3 });
    }
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  /* ---- paint ---- */
  const staticQuads: Quad[] = [];
  function buildAll() {
    quads.length = 0;
    buildStatic();
    staticQuads.length = 0;
    staticQuads.push(...quads);
  }

  function paint(t: number) {
    const o = octx!;
    o.setTransform(K / cellW, 0, 0, K / cellH, 0, 0);
    o.fillStyle = "#000";
    o.fillRect(0, 0, W, Hh);
    // floor and walls were built once; exhibits and visitor are depth-sorted by distance to the eye
    quads.length = 0;
    buildVisitor(t);
    const dyn = quads.slice();
    const list: { q: Quad; d: number }[] = [];
    for (const q of staticQuads) list.push({ q, d: depth(q) });
    for (const q of dyn) list.push({ q, d: depth(q) });
    list.sort((a, b) => b.d - a.d);
    rects.clear();
    for (const { q } of list) drawQuad(o, q);
  }

  function depth(q: Quad) {
    let d = 0;
    for (const p of q.pts) d += (p[0] - eye[0]) ** 2 + (p[1] - eye[1]) ** 2 + (p[2] - eye[2]) ** 2;
    return d / q.pts.length;
  }

  function drawQuad(o: CanvasRenderingContext2D, q: Quad) {
    const [a, b, c] = q.pts;
    // flat shading from the face normal; two-sided
    const n = norm(cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]));
    const k = q.emissive ?? 0;
    const diff = Math.abs(dot(n, light));
    const shadeK = k >= 1 ? 1 : (0.45 + 0.65 * diff) * (1 - k) + k;
    o.fillStyle = `#${shade(q.color, Math.min(1.3, shadeK)).toString(16).padStart(6, "0")}`;
    o.beginPath();
    let first = true;
    let r: Rect | undefined;
    if (q.owner) {
      r = rects.get(q.owner);
      if (!r) rects.set(q.owner, (r = { x0: 1e9, y0: 1e9, x1: -1e9, y1: -1e9 }));
    }
    for (const p of q.pts) {
      if (!project(p)) return;
      if (first) o.moveTo(P[0], P[1]);
      else o.lineTo(P[0], P[1]);
      first = false;
      if (r) {
        if (P[0] < r.x0) r.x0 = P[0];
        if (P[0] > r.x1) r.x1 = P[0];
        if (P[1] < r.y0) r.y0 = P[1];
        if (P[1] > r.y1) r.y1 = P[1];
      }
    }
    o.closePath();
    o.fill();
  }

  function exhibitAt(px: number, py: number) {
    let best: Exhibit | null = null, area = Infinity;
    for (const [e, r] of rects) {
      if (px < r.x0 - 6 || px > r.x1 + 6 || py < r.y0 - 6 || py > r.y1 + 6) continue;
      const a = (r.x1 - r.x0) * (r.y1 - r.y0);
      if (a < area) {
        area = a;
        best = e;
      }
    }
    return best;
  }

  /** Cast a ray through a canvas point onto the floor plane z = 0. */
  function floorAt(px: number, py: number) {
    const sx = px - W / 2, sy = Hh / 2 - py;
    const d: V3 = [fwd[0] * F + right[0] * sx + up[0] * sy, fwd[1] * F + right[1] * sx + up[1] * sy, fwd[2] * F + right[2] * sx + up[2] * sy];
    if (d[2] >= -1e-6) return null;
    const t = -eye[2] / d[2];
    return { x: eye[0] + d[0] * t, y: eye[1] + d[1] * t };
  }

  /* ---- ASCII pass ---- */
  function convert() {
    const d = octx!.getImageData(0, 0, off.width, off.height).data;
    const ow = off.width;
    const n = cols * rows;
    const inv = 1 / (K * K);
    const avgR = new Float32Array(n), avgG = new Float32Array(n), avgB = new Float32Array(n);
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        let r = 0, g = 0, b = 0;
        for (let dy = 0; dy < K; dy++) {
          const row = (j * K + dy) * ow;
          for (let dx = 0; dx < K; dx++) {
            const p = (row + i * K + dx) * 4;
            r += d[p];
            g += d[p + 1];
            b += d[p + 2];
          }
        }
        const idx = j * cols + i;
        avgR[idx] = r * inv;
        avgG[idx] = g * inv;
        avgB[idx] = b * inv;
        lum[idx] = (0.299 * r + 0.587 * g + 0.114 * b) * inv / 255;
      }
    }
    const L = (x: number, y: number) => lum[clamp(y, 0, rows - 1) * cols + clamp(x, 0, cols - 1)];
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const i = y * cols + x;
        const level = lum[i];
        if (level < cfg.darkThreshold) {
          grid.ch[i] = 0;
          continue;
        }
        const gx = -L(x - 1, y - 1) - 2 * L(x - 1, y) - L(x - 1, y + 1) + L(x + 1, y - 1) + 2 * L(x + 1, y) + L(x + 1, y + 1);
        const gy = -L(x - 1, y - 1) - 2 * L(x, y - 1) - L(x + 1, y - 1) + L(x - 1, y + 1) + 2 * L(x, y + 1) + L(x + 1, y + 1);
        const mag = Math.hypot(gx, gy) / 4;
        const isEdge = mag > cfg.edgeThreshold;
        grid.ch[i] = (isEdge ? edgeChar(gx, gy) : rampChar(cfg.ramp, Math.min(1, level * 1.7))).charCodeAt(0);
        const k = isEdge ? 1.7 : 1.4;
        grid.fg[i] = rgb(avgR[i] * k, avgG[i] * k, avgB[i] * k);
      }
    }
  }

  function draw() {
    const c = ctx!;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, W, Hh);
    drawGrid(c, grid, { cellW, cellH, font, gap: 3, quant: 3 });
  }

  /* ---- simulation ---- */
  function collides(x: number, y: number) {
    const r = cfg.playerRadius;
    const { w, h } = map.room;
    if (x < r + 0.05 || x > w - r - 0.05 || y < r + 0.25 || y > h - r) return true;
    for (const e of map.exhibits) {
      const f = footprint(e);
      if (!f) continue;
      if (x > f.x0 - r && x < f.x1 + r && y > f.y0 - r && y < f.y1 + r) return true;
    }
    return false;
  }

  function nearest(): Exhibit | null {
    let best: Exhibit | null = null, bd = 2.4;
    for (const e of map.exhibits) {
      let d: number;
      const f = footprint(e);
      if (f) {
        const cx = clamp(state.x, f.x0, f.x1), cy = clamp(state.y, f.y0, f.y1);
        d = Math.hypot(state.x - cx, state.y - cy);
      } else d = Math.hypot(state.y, state.x - clamp(state.x, e.x, e.x + e.w));
      if (d < bd) {
        bd = d;
        best = e;
      }
    }
    return best;
  }

  function step(dt: number) {
    let ix = axis.x, iy = axis.y;
    if (focused) {
      if (keys.has("KeyA") || keys.has("ArrowLeft")) ix -= 1;
      if (keys.has("KeyD") || keys.has("ArrowRight")) ix += 1;
      if (keys.has("KeyW") || keys.has("ArrowUp")) iy -= 1;
      if (keys.has("KeyS") || keys.has("ArrowDown")) iy += 1;
    }
    if (goal && ix === 0 && iy === 0) {
      const gx = goal.x - state.x, gy = goal.y - state.y;
      const gd = Math.hypot(gx, gy);
      if (gd < 0.15) goal = null;
      else {
        ix = gx / gd;
        iy = gy / gd;
      }
    }
    const il = Math.hypot(ix, iy);
    if (il > 1) {
      ix /= il;
      iy /= il;
    }
    vx += ix * cfg.accel * dt;
    vy += iy * cfg.accel * dt;
    const fr = Math.exp(-cfg.friction * dt);
    if (il === 0) {
      vx *= fr;
      vy *= fr;
    }
    const sp = Math.hypot(vx, vy);
    if (sp > cfg.maxSpeed) {
      vx *= cfg.maxSpeed / sp;
      vy *= cfg.maxSpeed / sp;
    }
    // move one axis at a time so sliding along walls works
    let nx = state.x + vx * dt;
    if (collides(nx, state.y)) {
      nx = state.x;
      vx = 0;
    }
    let ny = state.y + vy * dt;
    if (collides(nx, ny)) {
      ny = state.y;
      vy = 0;
    }
    state.x = nx;
    state.y = ny;
    const moving = Math.hypot(vx, vy) > 0.25;
    if (moving) {
      if (Math.abs(vx) > Math.abs(vy)) state.facing = vx > 0 ? "e" : "w";
      else state.facing = vy > 0 ? "s" : "n";
      walkPhase = (walkPhase + dt * 3.4) % 2;
    } else walkPhase = 0;
    state.moving = moving;
    const near = nearest();
    const changed = near !== state.near;
    state.near = near;
    // camera
    if (reducedMotion.matches || !camInit) {
      cam.x = state.x;
      cam.y = state.y;
      camInit = true;
    } else {
      const k = 1 - Math.exp(-cfg.cameraEase * dt);
      cam.x += (state.x - cam.x) * k;
      cam.y += (state.y - cam.y) * k;
    }
    // keep the room in frame near the edges
    cam.x = clamp(cam.x, 7.5, map.room.w - 7.5);
    cam.y = clamp(cam.y, 6, map.room.h - 3);
    return changed || moving;
  }

  /* ---- loop ---- */
  function running() {
    return !disposed && intersecting && !document.hidden;
  }

  function render(t: number, now: number, dt: number) {
    setCamera();
    buildAll();
    paint(t);
    convert();
    draw();
    drawExhibits(t, now, dt);
  }

  function frame(now: number) {
    raf = 0;
    if (!running()) return;
    if (lastNow && now - lastNow < 1000 / cfg.maxFps - 1) {
      raf = requestAnimationFrame(frame);
      return;
    }
    const dt = lastNow ? Math.min(0.05, (now - lastNow) / 1000) : 0;
    lastNow = now;
    const changed = step(dt);
    render((now - start) / 1000, now, dt);
    if (changed) cfg.onState?.(state);
    raf = requestAnimationFrame(frame);
  }

  function schedule() {
    stop();
    if (!running()) return;
    if (!start) start = performance.now();
    lastNow = 0;
    raf = requestAnimationFrame(frame);
  }
  function stop() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  }

  /* ---- input ---- */
  const MOVE_KEYS = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);
  const onKeyDown = (e: KeyboardEvent) => {
    if (!focused) return;
    if (MOVE_KEYS.has(e.code)) {
      keys.add(e.code);
      goal = null;
      e.preventDefault();
    }
  };
  const onKeyUp = (e: KeyboardEvent) => {
    keys.delete(e.code);
  };
  const onBlur = () => keys.clear();
  const onVisibility = () => (document.hidden ? stop() : schedule());
  const ro = new ResizeObserver(() => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      layout();
      schedule();
    }, 120);
  });
  ro.observe(parent);
  const io = new IntersectionObserver(
    (entries) => {
      intersecting = entries.some((e) => e.isIntersecting);
      if (intersecting) schedule();
      else stop();
    },
    { threshold: 0 }
  );
  io.observe(canvas);
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  window.addEventListener("blur", onBlur);
  document.addEventListener("visibilitychange", onVisibility);
  if ("fonts" in document) {
    document.fonts.load(`12px ${family()}`).then(() => {
      if (disposed) return;
      layout();
      schedule();
    });
  }

  layout();
  schedule();

  return {
    dispose() {
      disposed = true;
      stop();
      window.clearTimeout(resizeTimer);
      ro.disconnect();
      io.disconnect();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibility);
    },
    setFocused(on) {
      focused = on;
      if (!on) keys.clear();
    },
    setAxis(x, y) {
      axis.x = clamp(x, -1, 1);
      axis.y = clamp(y, -1, 1);
      if (x || y) goal = null;
    },
    walkTo(x, y) {
      goal = { x: clamp(x, 0.5, map.room.w - 0.5), y: clamp(y, 0.8, map.room.h - 0.5) };
    },
    exhibitAt,
    floorAt,
    state,
  };
}
