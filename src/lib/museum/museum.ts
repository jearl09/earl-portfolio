/**
 * The Play page museum: a long gallery hall seen head-on, drawn as text.
 *
 * The world is not rasterised through a photo-to-ASCII pass. Each cell asks
 * what surface sits behind it (back wall, floor, side wall) by unprojecting
 * its centre through a pinhole camera, shades it from the spotlights, and
 * picks a glyph from that material's own small ramp. Geometry edges are
 * stroked with line glyphs. Only the visitor and the photo-based pieces go
 * through a luminance + Sobel pass, at a higher contrast than the room.
 *
 * Camera: eye at (cam.x, hall.depth + camBack, camH) looking straight at the
 * back wall, so the wall is flat on screen, the floor recedes toward it, and
 * the side walls only show at the ends of the hall.
 */
import { createAsciiImageCore, edgeChar, rampChar, type AsciiImageCore } from "../asciiImage";
import { createBlackHoleCore, type BlackHoleCore } from "../blackhole";
import { drawGrid, makeGrid, measureAdvance, monoFamily, scaleRgb, sizeGrid, type GlyphGrid } from "../grid";
import { createHourglassCore, type HourglassCore } from "../hourglass";
import { createMeadowCore, type MeadowCore } from "../meadow";
import { createWingsCore, type WingsCore } from "../wings";
import { CASE_GLASS_H, MUSEUM_MAP, PLANTER_GROWTH, footprint, type Exhibit, type MuseumMap } from "./map";

export const MUSEUM_CONFIG = {
  // CSS px per cell for the room; the exhibits draw at their own finer cell.
  cellWidth: 8,
  cellWidthMobile: 9,
  exhibitCellWidth: 3.4,
  exhibitCellWidthMobile: 4.2,
  portraitSrc: "/about-photo.jpeg",
  // Camera: metres behind the front of the hall, eye height, and the zoom,
  // given as the share of the canvas height the back wall fills.
  camBack: 14,
  camH: 1.7,
  wallFrac: 0.46,
  // Rows of ceiling kept above the wall top.
  topMargin: 2,
  // How quickly the camera settles on the visitor (per second). Reduced motion snaps.
  cameraEase: 5,
  // Visitor movement: acceleration and top speed in m/s, friction per second, body radius.
  accel: 30,
  maxSpeed: 3.2,
  friction: 10,
  playerRadius: 0.3,
  // Frame-rate cap. 30 keeps laptops cool.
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
  /** Floor point under a canvas point (CSS px), or null if the point is not on the floor. */
  floorAt(px: number, py: number): { x: number; y: number } | null;
  /** Smoothed frame time of the last frames, ms of work per frame. */
  frameMs(): number;
  readonly state: MuseumState;
}

type Rect = { x0: number; y0: number; x1: number; y1: number };

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const hash = (i: number, j: number) => {
  let h = (i * 374761393 + j * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
function mixRgb(a: number, b: number, t: number) {
  const r = ((a >> 16) & 255) + (((b >> 16) & 255) - ((a >> 16) & 255)) * t;
  const g = ((a >> 8) & 255) + (((b >> 8) & 255) - ((a >> 8) & 255)) * t;
  const bl = (a & 255) + ((b & 255) - (a & 255)) * t;
  return (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(bl);
}

/* ---- materials: each has a small ramp and a colour; shade 0..1 picks the glyph ---- */
const WALL_RAMP = " .:-=";
const BOX_RAMP = " .:=#";
const PLAYER_RAMP = " .:-=+*#%@";
const FLOOR = 0x5a534a;
const WALL = 0x6e7686;
const SIDE = 0x5c6372;
const LINE = 0x8a8f9c;
const BASEBOARD = 0x5a5e68;
const PEDESTAL = 0x9a9282;
const PLANTER = 0x7c7a66;
const PLANTER_TOP = 0x74805c;
const GLASS = 0x9fb4c8;
const DOOR_FRAME = 0xb08a5a;
const GOLD = 0xc9a85a;
const BRASS = 0xb59b5a;
const PLATE = 0x7a7f8a;
const GLOW = 0xff7a1a;
const SHADOW = 0x2e2b27;
const BG = 0x0c0c0c;

export function createMuseum(canvas: HTMLCanvasElement, options: MuseumOptions = {}): MuseumHandle {
  const cfg = { ...MUSEUM_CONFIG, ...options };
  const map = cfg.map ?? MUSEUM_MAP;
  const hall = map.hall;
  const ctx = canvas.getContext("2d", { alpha: false });
  const parent = canvas.parentElement ?? document.body;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const family = () => monoFamily(cfg.fontFamily);

  let W = 0, Hh = 0, dpr = 1, cols = 0, rows = 0, cellW = 7, cellH = 12, font = "", F = 100, yh = 0;
  let raf = 0, lastNow = 0, start = 0, intersecting = true, disposed = false, resizeTimer = 0, focused = false;
  let grid = makeGrid(1, 1);
  let frameAvg = 0;
  // line glyphs: box drawing if the font has it at the same advance, else ASCII
  let L_H = "-", L_V = "|", L_TL = "+", L_TR = "+", L_BL = "+", L_BR = "+", L_D1 = "/", L_D2 = "\\", L_DOT = ".", L_DBL = "=";

  /* ---- state ---- */
  const state: MuseumState = { x: map.spawn.x, y: map.spawn.y, facing: "s", moving: false, near: null };
  let vx = 0, vy = 0, walkPhase = 0;
  const cam = { x: map.spawn.x, init: false };
  const keys = new Set<string>();
  const axis = { x: 0, y: 0 };
  let goal: { x: number; y: number } | null = null;

  /* ---- camera ---- */
  const eyeY = () => hall.depth + cfg.camBack;
  const depthWall = () => eyeY();
  /** Screen x of world x at depth d. */
  const sx = (x: number, d: number) => W / 2 + ((x - cam.x) * F) / d;
  /** Screen y of world z at depth d. */
  const sy = (z: number, d: number) => yh - ((z - cfg.camH) * F) / d;
  const ppm = (d: number) => F / d;

  function layout() {
    const rect = parent.getBoundingClientRect();
    W = Math.max(1, Math.round(rect.width));
    Hh = Math.max(1, Math.round(rect.height));
    dpr = Math.min(window.devicePixelRatio || 1, cfg.maxDpr);
    const c = ctx!;
    const advance = measureAdvance(c, family());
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
    grid = sizeGrid(grid, cols, rows);
    F = (cfg.wallFrac * Hh * depthWall()) / hall.wallH;
    yh = cfg.topMargin * cellH + ((hall.wallH - cfg.camH) * F) / depthWall();
    // does the font carry box drawing at the mono advance?
    c.font = font;
    const m = c.measureText("M").width;
    const box = Math.abs(c.measureText("─").width - m) < m * 0.08 && Math.abs(c.measureText("│").width - m) < m * 0.08;
    if (box) {
      L_H = "─"; L_V = "│"; L_TL = "┌"; L_TR = "┐"; L_BL = "└"; L_BR = "┘"; L_DBL = "═";
    } else {
      L_H = "-"; L_V = "|"; L_TL = "+"; L_TR = "+"; L_BL = "+"; L_BR = "+"; L_DBL = "=";
    }
    L_D1 = "/"; L_D2 = "\\";
    L_DOT = Math.abs(c.measureText("·").width - m) < m * 0.08 ? "·" : ".";
    layoutExhibits(advance);
    cam.init = false;
  }

  function setCamera(dt: number) {
    const half = (W / 2) * (depthWall() / F);
    const target = hall.length < 2 * half ? hall.length / 2 : clamp(state.x, half, hall.length - half);
    if (!cam.init || reducedMotion.matches) {
      cam.x = target;
      cam.init = true;
    } else {
      const k = 1 - Math.exp(-cfg.cameraEase * dt);
      cam.x += (target - cam.x) * k;
    }
  }

  /* ---- lights ---- */
  type Light = { x: number; y: number; w: number; door: boolean };
  const lights: Light[] = map.exhibits.map((e) => ({
    x: e.x + e.w / 2,
    y: e.kind === "wall" || e.kind === "door" ? 1.1 : e.y + e.d + 0.9,
    w: e.w,
    door: e.kind === "door",
  }));

  /** Spot cone on the back wall at (x, z): narrow at the ceiling, wide at the floor. */
  function wallLight(x: number, z: number) {
    let s = 0;
    const zt = z / hall.wallH;
    for (const l of lights) {
      const sig = l.w * 0.35 + 0.5 + 1.3 * (1 - zt);
      const dx = x - l.x;
      s += 0.72 * Math.exp(-(dx * dx) / (2 * sig * sig)) * (0.5 + 0.5 * zt);
    }
    return s;
  }
  /** Pools on the floor; returns [brightness, warmth from the door]. */
  function floorLight(x: number, y: number): [number, number] {
    let s = 0, warm = 0;
    for (const l of lights) {
      const rx = l.w / 2 + 1.1, ry = 1.0;
      const dx = (x - l.x) / rx, dy = (y - l.y) / ry;
      const k = Math.exp(-(dx * dx + dy * dy) * 1.4);
      if (l.door) {
        const dx2 = (x - l.x) / 2.4, dy2 = (y - 1.3) / 2.0;
        const k2 = Math.exp(-(dx2 * dx2 + dy2 * dy2) * 1.6);
        s += 0.6 * k2;
        warm += k2;
      } else s += 0.46 * k;
    }
    return [s, Math.min(1, warm)];
  }

  /* ---- the world pass: one glyph per cell from the surface behind it ---- */
  function put(c: number, r: number, ch: string, color: number) {
    if (c < 0 || r < 0 || c >= cols || r >= rows) return;
    const i = r * cols + c;
    grid.ch[i] = ch.charCodeAt(0);
    grid.fg[i] = color;
  }
  function clearCell(c: number, r: number) {
    if (c < 0 || r < 0 || c >= cols || r >= rows) return;
    grid.ch[r * cols + c] = 0;
  }

  function paintWorld() {
    const ex = cam.x, ez = cfg.camH, ey = eyeY(), dw = depthWall();
    const L = hall.length;
    const shx = state.x, shy = state.y;
    for (let r = 0; r < rows; r++) {
      const py = (r + 0.5) * cellH;
      for (let c = 0; c < cols; c++) {
        const px = (c + 0.5) * cellW;
        const i = r * cols + c;
        grid.ch[i] = 0;
        const nx = (px - W / 2) / F, nz = (yh - py) / F; // ray direction per unit depth
        // back wall
        const xw = ex + nx * dw, zw = ez + nz * dw;
        if (xw >= 0 && xw <= L && zw >= 0 && zw <= hall.wallH) {
          const s = 0.27 + 0.06 * (zw / hall.wallH) + wallLight(xw, zw);
          const lv = clamp(s + (hash(c, r) - 0.5) * 0.1, 0, 1);
          const g = rampChar(WALL_RAMP, lv);
          if (g !== " ") {
            grid.ch[i] = g.charCodeAt(0);
            grid.fg[i] = scaleRgb(WALL, 0.5 + 0.5 * lv);
          }
          continue;
        }
        // floor
        if (nz < 0) {
          const d = -ez / nz;
          if (d <= dw) {
            const xf = ex + nx * d, yf = ey - d;
            if (xf >= 0 && xf <= L) {
              const [pool, warm] = floorLight(xf, yf);
              let s = 0.07 + pool;
              const gx = Math.abs(xf / 2 - Math.round(xf / 2)) * 2, gy = Math.abs(yf / 2 - Math.round(yf / 2)) * 2;
              const onGrid = gx < 0.05 || gy < 0.07;
              // the visitor's shadow
              const dx = xf - shx, dy = yf - shy;
              const shadow = Math.exp(-(dx * dx) / 0.16 - (dy * dy) / 0.04);
              s *= 1 - 0.9 * shadow;
              const lv = clamp(s + (hash(c, r + 7) - 0.5) * 0.14, 0, 1);
              let g = lv < 0.1 ? " " : lv < 0.22 ? L_DOT : lv < 0.42 ? "." : lv < 0.6 ? "," : "`";
              let col = scaleRgb(mixRgb(FLOOR, GLOW, warm * 0.8), 0.35 + 0.65 * Math.min(1, s * 1.4));
              if (onGrid && s < 0.5) {
                g = L_DOT;
                col = scaleRgb(FLOOR, 0.45 + pool);
              }
              if (shadow > 0.45) {
                g = ".";
                col = SHADOW;
              }
              if (g !== " ") {
                grid.ch[i] = g.charCodeAt(0);
                grid.fg[i] = col;
              }
              continue;
            }
          }
        }
        // side walls at the ends of the hall
        let d = 0;
        if (nx < 0 && ex > 0) d = -ex / nx;
        else if (nx > 0 && ex < L) d = (L - ex) / nx;
        if (d > 0 && d <= dw) {
          const zs = ez + nz * d, ys = ey - d;
          if (zs >= 0 && zs <= hall.wallH && ys >= 0 && ys <= hall.depth) {
            const s = 0.12 + 0.06 * (zs / hall.wallH) + 0.1 * (1 - ys / hall.depth);
            const lv = clamp(s + (hash(c, r + 3) - 0.5) * 0.08, 0, 1);
            const g = rampChar(WALL_RAMP, lv);
            if (g !== " ") {
              grid.ch[i] = g.charCodeAt(0);
              grid.fg[i] = scaleRgb(SIDE, 0.45 + 0.55 * lv);
            }
          }
        }
      }
    }
  }

  /* ---- line glyphs from geometry edges ---- */
  function cellOf(px: number, py: number): [number, number] {
    return [Math.floor(px / cellW), Math.floor(py / cellH)];
  }
  /** Stroke a screen-space line (CSS px) with glyphs chosen from its slope. */
  function line(x0: number, y0: number, x1: number, y1: number, color: number, glyph?: string) {
    const [c0, r0] = cellOf(x0, y0), [c1, r1] = cellOf(x1, y1);
    const dc = c1 - c0, dr = r1 - r0;
    const g = glyph ?? (Math.abs(dc) >= 2.5 * Math.abs(dr) ? L_H : Math.abs(dr) >= 2.5 * Math.abs(dc) ? L_V : (dc > 0) === (dr > 0) ? L_D2 : L_D1);
    const n = Math.max(Math.abs(dc), Math.abs(dr));
    if (n === 0) {
      put(c0, r0, g, color);
      return;
    }
    for (let k = 0; k <= n; k++) {
      put(Math.round(c0 + (dc * k) / n), Math.round(r0 + (dr * k) / n), g, color);
    }
  }
  /** Axis-aligned rectangle outline with corner glyphs. */
  function rectLines(x0: number, y0: number, x1: number, y1: number, color: number, inset = 0) {
    let [c0, r0] = cellOf(x0, y0);
    let [c1, r1] = cellOf(x1, y1);
    c0 -= inset; r0 -= inset; c1 += inset; r1 += inset;
    if (c1 <= c0 || r1 <= r0) return;
    for (let c = c0 + 1; c < c1; c++) {
      put(c, r0, L_H, color);
      put(c, r1, L_H, color);
    }
    for (let r = r0 + 1; r < r1; r++) {
      put(c0, r, L_V, color);
      put(c1, r, L_V, color);
    }
    put(c0, r0, L_TL, color);
    put(c1, r0, L_TR, color);
    put(c0, r1, L_BL, color);
    put(c1, r1, L_BR, color);
  }
  function fillRect(x0: number, y0: number, x1: number, y1: number, fn: (c: number, r: number) => void) {
    const [c0, r0] = cellOf(x0, y0), [c1, r1] = cellOf(x1, y1);
    for (let r = Math.max(0, r0); r <= Math.min(rows - 1, r1); r++) for (let c = Math.max(0, c0); c <= Math.min(cols - 1, c1); c++) fn(c, r);
  }
  function text(c: number, r: number, s: string, color: number) {
    for (let k = 0; k < s.length; k++) put(c + k, r, s[k], color);
  }

  function paintArchitecture() {
    const dw = depthWall(), L = hall.length;
    // ceiling line and baseboard along the back wall
    line(sx(0, dw), sy(hall.wallH, dw), sx(L, dw), sy(hall.wallH, dw), LINE);
    line(sx(0, dw), sy(0, dw), sx(L, dw), sy(0, dw), BASEBOARD, "_");
    // the hall ends: corner, and the side-wall edges running toward the viewer
    const df = eyeY() - hall.depth;
    for (const x of [0, L]) {
      line(sx(x, dw), sy(0, dw), sx(x, dw), sy(hall.wallH, dw), LINE);
      line(sx(x, dw), sy(hall.wallH, dw), sx(x, df), sy(hall.wallH, df), LINE);
      line(sx(x, dw), sy(0, dw), sx(x, df), sy(0, df), BASEBOARD);
      line(sx(x, df), sy(0, df), sx(x, df), sy(hall.wallH, df), LINE);
    }
  }

  /* ---- floor pieces: a lit top face, a darker front face, soft outlines ---- */
  function paintBox(e: Exhibit) {
    const dFront = eyeY() - (e.y + e.d), dBack = eyeY() - e.y;
    const isPlanter = e.kind === "planter";
    const col = isPlanter ? PLANTER : PEDESTAL;
    const topCol = isPlanter ? PLANTER_TOP : PEDESTAL;
    const [pool] = floorLight(e.x + e.w / 2, e.y + e.d + 0.5);
    const lit = 0.42 + pool * 0.8;
    // front face
    const fx0 = sx(e.x, dFront), fx1 = sx(e.x + e.w, dFront), fz0 = sy(0, dFront), fz1 = sy(e.z1, dFront);
    fillRect(fx0, fz1, fx1, fz0, (c, r) => {
      const lv = clamp(lit * (1 - 0.35 * ((r * cellH - fz1) / Math.max(1, fz0 - fz1))) + (hash(c, r + 11) - 0.5) * 0.1, 0, 1);
      put(c, r, rampChar(BOX_RAMP, lv), scaleRgb(col, 0.4 + 0.6 * lv));
    });
    // top face: trapezoid between the front top edge and the back top edge
    const bx0 = sx(e.x, dBack), bx1 = sx(e.x + e.w, dBack), bz1 = sy(e.z1, dBack);
    const [, rTop] = cellOf(0, bz1), [, rBot] = cellOf(0, fz1);
    for (let r = rTop; r < rBot; r++) {
      const t = rBot === rTop ? 0 : (r - rTop) / (rBot - rTop);
      const xa = bx0 + (fx0 - bx0) * t, xb = bx1 + (fx1 - bx1) * t;
      const [ca] = cellOf(xa, 0), [cb] = cellOf(xb, 0);
      for (let c = ca; c <= cb; c++) {
        const lv = clamp(lit + 0.3 + (hash(c, r + 5) - 0.5) * 0.1, 0, 1);
        put(c, r, rampChar(BOX_RAMP, lv), scaleRgb(topCol, 0.5 + 0.5 * lv));
      }
    }
    const edge = scaleRgb(col, isPlanter ? 0.75 : 0.95);
    rectLines(fx0, fz1, fx1, fz0, edge);
    line(bx0, bz1, bx1, bz1, edge);
    line(bx0, bz1, fx0, fz1, edge);
    line(bx1, bz1, fx1, fz1, edge);
    if (e.kind === "case") {
      // glass: thin bright edges, open inside, one faint reflection streak
      const gz = sy(e.z1 + CASE_GLASS_H, dFront), gzb = sy(e.z1 + CASE_GLASS_H, dBack);
      rectLines(fx0, gz, fx1, fz1, GLASS);
      line(bx0, gzb, bx1, gzb, GLASS);
      line(bx0, gzb, fx0, gz, GLASS);
      line(bx1, gzb, fx1, gz, GLASS);
      line(bx0, gzb, bx0, bz1, scaleRgb(GLASS, 0.6));
      line(bx1, gzb, bx1, bz1, scaleRgb(GLASS, 0.6));
      const [c0, r0] = cellOf(fx0, gz), [c1, r1] = cellOf(fx1, fz1);
      const h = r1 - r0, w = c1 - c0;
      for (let k = 1; k < h - 1; k++) {
        const c = c1 - 1 - Math.round((k / h) * Math.min(w - 2, h * 0.5));
        if (c > c0) put(c, r0 + k, L_D1, scaleRgb(GLASS, 0.45));
      }
    }
  }

  /* ---- wall furniture: the portrait frame and plaque, the wings' plate, the doorway ---- */
  function paintWallFurniture(e: Exhibit, near: boolean) {
    const dw = depthWall();
    const x0 = sx(e.x, dw), x1 = sx(e.x + e.w, dw), z0 = sy(e.z0, dw), z1 = sy(e.z1, dw);
    if (e.id === "portrait") {
      fillRect(x0, z1, x1, z0, clearCell);
      rectLines(x0, z1, x1, z0, GOLD);
      rectLines(x0, z1, x1, z0, scaleRgb(GOLD, 0.7), 1);
      const [c0, r0] = cellOf(x0, z0);
      const [c1] = cellOf(x1, z0);
      const label = `${e.index}  ${e.title.toUpperCase()}`;
      const cw = Math.max(label.length + 2, Math.round((c1 - c0) * 0.6));
      const cc = Math.round((c0 + c1) / 2 - cw / 2);
      for (let c = cc; c < cc + cw; c++) {
        put(c, r0 + 2, L_H, BRASS);
        put(c, r0 + 4, L_H, BRASS);
        put(c, r0 + 3, " ", BRASS);
      }
      put(cc, r0 + 2, L_TL, BRASS); put(cc + cw - 1, r0 + 2, L_TR, BRASS);
      put(cc, r0 + 4, L_BL, BRASS); put(cc + cw - 1, r0 + 4, L_BR, BRASS);
      put(cc, r0 + 3, L_V, BRASS); put(cc + cw - 1, r0 + 3, L_V, BRASS);
      text(Math.round((c0 + c1) / 2 - label.length / 2), r0 + 3, label, BRASS);
    } else if (e.id === "wings") {
      // mounting plate between the wings and a bracket up to the ceiling line
      const cx = (x0 + x1) / 2;
      const pw = 0.14 * ppm(dw);
      fillRect(cx - pw, z1, cx + pw, z0, (c, r) => put(c, r, ":", PLATE));
      line(cx, sy(hall.wallH, dw), cx, z1, scaleRgb(PLATE, 0.8), L_V);
      line(cx - pw, z0, cx + pw, z0, PLATE, "_");
    } else if (e.id === "blackhole") {
      fillRect(x0, z1, x1, z0, clearCell);
      rectLines(x0, z1, x1, z0, DOOR_FRAME, 1);
      rectLines(x0, z1, x1, z0, scaleRgb(DOOR_FRAME, 0.6), 2);
      // threshold on the floor just in front of the opening
      const dt = eyeY() - 0.35;
      line(sx(e.x - 0.15, dt), sy(0, dt), sx(e.x + e.w + 0.15, dt), sy(0, dt), DOOR_FRAME, L_DBL);
      if (near) {
        const s = "[E] enter";
        const [cc, rr] = cellOf((x0 + x1) / 2, z1);
        text(Math.round(cc - s.length / 2), rr - 3, s, GLOW);
      }
    }
  }

  /* ---- the exhibits themselves: each core renders into its own fine grid,
          drawn crisply over the room at the projected rect of its surface ---- */
  interface Mounted {
    e: Exhibit;
    grid: GlyphGrid;
    cols: number;
    rows: number;
    /** World rect of the display surface: x range, z range, depth y. */
    x0: number;
    x1: number;
    z0: number;
    z1: number;
    y: number;
    /** Cells darker than this are transparent. */
    dark: number;
    rect: Rect;
    render(t: number, now: number, dt: number): void;
  }
  const mounted: Mounted[] = [];
  let exCellW = 3.4, exCellH = 5.5, exFont = "";
  let hourglass: HourglassCore | null = null, hourSpin = 0;
  let meadow: MeadowCore | null = null;
  let wings: WingsCore | null = null;
  let portrait: AsciiImageCore | null = null, portraitShown = false, lastRipple = 0;
  let hole: BlackHoleCore | null = null;

  function layoutExhibits(advance: number) {
    exCellW = window.innerWidth < 768 ? cfg.exhibitCellWidthMobile : cfg.exhibitCellWidth;
    const fs = exCellW / advance;
    exCellH = fs;
    exFont = `${fs.toFixed(2)}px ${family()}`;
    mounted.length = 0;
    for (const e of map.exhibits) {
      let x0 = e.x, x1 = e.x + e.w, z0 = e.z0, z1 = e.z1, y = 0, dark = 0.06;
      if (e.kind === "case") {
        x0 = e.x + 0.05; x1 = e.x + e.w - 0.05; z0 = e.z1 + 0.04; z1 = e.z1 + CASE_GLASS_H - 0.08; y = e.y + e.d * 0.5;
      } else if (e.kind === "planter") {
        x0 = e.x + 0.1; x1 = e.x + e.w - 0.1; z0 = e.z1 - 0.25; z1 = e.z1 + PLANTER_GROWTH; y = e.y + e.d * 0.45;
      } else if (e.kind === "wall") {
        x0 = e.x + 0.04; x1 = e.x + e.w - 0.04; z0 = e.z0 + 0.04; z1 = e.z1 - 0.04; y = 0;
      } else {
        y = 0.02; dark = 0.02;
      }
      const k = ppm(eyeY() - y);
      const c = Math.max(8, Math.round(((x1 - x0) * k) / exCellW));
      const r = Math.max(6, Math.round(((z1 - z0) * k) / exCellH));
      const g = makeGrid(c, r);
      const m: Mounted = { e, grid: g, cols: c, rows: r, x0, x1, z0, z1, y, dark, rect: { x0: 0, y0: 0, x1: 0, y1: 0 }, render: () => {} };
      const gw = c * exCellW, gh = r * exCellH;
      if (e.id === "hourglass") {
        hourglass ??= createHourglassCore({ particleCount: 90 });
        hourglass.resize(c, r, exCellW, exCellH);
        hourglass.setColors(0xfafafa, 0xff6a00, BG);
        m.render = (t, _now, dt) => {
          const reduced = reducedMotion.matches;
          if (!reduced) hourSpin += dt * 0.5;
          hourglass!.render(g, Date.now(), t, hourSpin, reduced);
        };
      } else if (e.id === "meadow") {
        meadow ??= createMeadowCore({ horizon: 0.5, starDensity: 0, bladesRange: [150, 260], flowersRange: [24, 36] });
        meadow.resize(c, r, exCellW, exCellH, 0.5);
        m.render = (t) => {
          if (state.near === e) {
            const u = clamp((state.x - x0) / (x1 - x0), 0, 1);
            meadow!.setRepel(u * gw, gh, gw * 0.22);
          } else meadow!.setRepel(0, 0, 0);
          meadow!.render(g, t, reducedMotion.matches);
        };
      } else if (e.id === "wings") {
        wings ??= createWingsCore({ mounted: true, grain: 0.2 });
        wings.resize(c, r, exCellW, exCellH);
        wings.load().then(() => schedule()).catch(() => {});
        m.render = (t) => wings!.render(g, t, reducedMotion.matches);
      } else if (e.id === "portrait") {
        portrait ??= createAsciiImageCore(cfg.portraitSrc, { cellWidth: exCellW, zoom: 1.1, twinkle: 0 });
        portrait.resize(c, r, exCellW, exCellH);
        portrait.load().then(() => schedule()).catch((err) => console.warn("museum: portrait failed to load", err));
        m.render = (_t, now) => {
          if (!portraitShown && state.near === e) {
            portraitShown = true;
            if (!reducedMotion.matches) portrait!.startIntro(now);
          }
          if (portraitShown && state.near === e && !state.moving && !reducedMotion.matches && now - lastRipple > 900) {
            lastRipple = now;
            portrait!.ripple(gw * (0.3 + 0.4 * Math.random()), gh * (0.3 + 0.4 * Math.random()), gw * 0.22, now);
          }
          portrait!.render(g, now);
          if (!portraitShown) {
            // hung but unlit until the visitor first walks up
            const n = c * r;
            for (let i = 0; i < n; i++) if (g.ch[i]) g.fg[i] = scaleRgb(g.fg[i], 0.3);
          }
        };
      } else if (e.id === "blackhole") {
        hole ??= createBlackHoleCore({ holeSize: 0.2, starDensity: 0.03, parallax: 0, flicker: 0.4 });
        hole.resize(c, r, exCellW, exCellH, false);
        m.render = (t) => hole!.render(g, reducedMotion.matches ? 1.5 : t, 0, 0);
      }
      mounted.push(m);
    }
  }

  /** Projected screen rect of a mounted surface. */
  function surfaceRect(m: Mounted): Rect {
    const d = eyeY() - m.y;
    return { x0: sx(m.x0, d), y0: sy(m.z1, d), x1: sx(m.x1, d), y1: sy(m.z0, d) };
  }

  function drawExhibit(m: Mounted, t: number, now: number, dt: number) {
    const c = ctx!;
    const r = m.rect;
    if (r.x1 < 0 || r.x0 > W || r.y1 < 0 || r.y0 > Hh) return;
    m.render(t, now, dt);
    // near-black cells are transparent so the wall shows through
    const g = m.grid, n = m.cols * m.rows, lim = m.dark * 255 * 3;
    for (let i = 0; i < n; i++) {
      if (!g.ch[i]) continue;
      const f = g.fg[i];
      if (((f >> 16) & 255) + ((f >> 8) & 255) + (f & 255) < lim) g.ch[i] = 0;
    }
    const gw = m.cols * exCellW, gh = m.rows * exCellH;
    const sxk = (r.x1 - r.x0) / gw, syk = (r.y1 - r.y0) / gh;
    c.setTransform(dpr * sxk, 0, 0, dpr * syk, r.x0 * dpr, r.y0 * dpr);
    drawGrid(c, g, { cellW: exCellW, cellH: exCellH, font: exFont, gap: 4, quant: 3 });
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  /* ---- the visitor: shapes drawn to a small canvas, read back as luminance,
          Sobel edges + its own ramp, blitted with a one-cell dark halo ---- */
  const K = 3;
  const sprite = document.createElement("canvas");
  const sctx = sprite.getContext("2d", { willReadFrequently: true })!;
  let pgrid = makeGrid(1, 1);
  let plum = new Float32Array(1);
  const SPR_W = 1.4, SPR_H = 2.25; // metres covered by the sprite box
  const occluders: Rect[] = [];

  function drawFigure(c2: CanvasRenderingContext2D, w: number, h: number, k: number) {
    // k = px per metre; origin bottom-centre is the visitor's feet
    const ox = w / 2, oy = h - 0.12 * k;
    const X = (m: number) => ox + m * k, Z = (m: number) => oy - m * k;
    const f = state.facing;
    const side = f === "e" ? 1 : f === "w" ? -1 : 0;
    const ph = walkPhase * Math.PI;
    const stride = state.moving ? Math.sin(ph) : 0;
    const bob = state.moving ? Math.abs(Math.sin(ph)) * 0.04 : 0;
    const breathe = 0.012 * Math.sin((performance.now() / 1000) * 2.1);
    const coat = f === "n" ? "#7c7398" : "#9088b0";
    const coatDark = "#5a5374";
    const hat = f === "n" ? "#6a6388" : "#7d7599";
    const skin = "#e4d2b4";
    c2.clearRect(0, 0, w, h);
    // feet: alternate forward/back (side view) or apart/lift (front view)
    c2.fillStyle = "#3a3548";
    if (side) {
      for (const s of [-1, 1]) {
        const fx = X(side * s * 0.16 * stride), fz = Z(0.02 + (s * stride > 0 ? 0.08 * Math.abs(stride) : 0));
        c2.beginPath();
        c2.ellipse(fx + side * 0.06 * k, fz, 0.17 * k, 0.07 * k, 0, 0, Math.PI * 2);
        c2.fill();
      }
    } else {
      for (const s of [-1, 1]) {
        const lift = s * stride > 0 ? 0.1 * Math.abs(stride) : 0;
        c2.beginPath();
        c2.ellipse(X(s * 0.15), Z(0.03 + lift), 0.12 * k, 0.06 * k, 0, 0, Math.PI * 2);
        c2.fill();
      }
    }
    // coat: long, hem wider than the shoulders, lit from the upper left
    const hem = side ? 0.34 : 0.48, sh = side ? 0.22 : 0.3, hz = 0.2 + bob, sz = 1.5 + bob + breathe;
    const grad = c2.createLinearGradient(X(-hem), 0, X(hem), 0);
    grad.addColorStop(0, f === "n" ? coat : "#aaa2c6");
    grad.addColorStop(0.55, coat);
    grad.addColorStop(1, coatDark);
    c2.fillStyle = grad;
    c2.beginPath();
    const sway = state.moving ? 0.03 * stride : 0;
    c2.moveTo(X(-hem + sway), Z(hz));
    c2.lineTo(X(hem + sway), Z(hz));
    c2.lineTo(X(sh), Z(sz));
    c2.quadraticCurveTo(X(0), Z(sz + 0.12), X(-sh), Z(sz));
    c2.closePath();
    c2.fill();
    // lapel / opening seam when facing the viewer; a back seam when facing away
    if (!side) {
      c2.strokeStyle = f === "s" ? "#4a4460" : "#6a6388";
      c2.lineWidth = Math.max(1, 0.03 * k);
      c2.beginPath();
      c2.moveTo(X(0), Z(sz - 0.05));
      c2.lineTo(X(0.02 * stride), Z(hz + 0.1));
      c2.stroke();
    } else {
      // the leading arm
      c2.fillStyle = coatDark;
      c2.beginPath();
      c2.ellipse(X(side * 0.16), Z(1.05 + bob), 0.07 * k, 0.32 * k, side * 0.15, 0, Math.PI * 2);
      c2.fill();
    }
    // head and face under the brim
    const hz0 = 1.62 + bob + breathe;
    c2.fillStyle = f === "n" ? "#3a3548" : skin;
    c2.beginPath();
    c2.ellipse(X(side * 0.05), Z(hz0), 0.13 * k, 0.14 * k, 0, 0, Math.PI * 2);
    c2.fill();
    if (f === "s") {
      c2.fillStyle = "#3a3548";
      c2.fillRect(X(-0.07), Z(hz0 + 0.03), 0.04 * k, 0.03 * k);
      c2.fillRect(X(0.03), Z(hz0 + 0.03), 0.04 * k, 0.03 * k);
    }
    // hat: brim wider than the shoulders, crown on top
    const bz = 1.74 + bob + breathe;
    c2.fillStyle = hat;
    c2.beginPath();
    c2.ellipse(X(side * 0.04), Z(bz), (side ? 0.5 : 0.56) * k, 0.085 * k, side * 0.06, 0, Math.PI * 2);
    c2.fill();
    c2.fillStyle = "#8e86aa";
    c2.beginPath();
    c2.ellipse(X(side * 0.04), Z(bz - 0.02), (side ? 0.5 : 0.56) * k, 0.045 * k, side * 0.06, Math.PI, Math.PI * 2);
    c2.fill();
    c2.fillStyle = hat;
    const cw = 0.24, chh = 0.3;
    c2.beginPath();
    c2.moveTo(X(-cw + side * 0.04), Z(bz));
    c2.lineTo(X(cw + side * 0.04), Z(bz));
    c2.lineTo(X(cw * 0.85 + side * 0.06), Z(bz + chh));
    c2.quadraticCurveTo(X(side * 0.04), Z(bz + chh + 0.06), X(-cw * 0.85 + side * 0.02), Z(bz + chh));
    c2.closePath();
    c2.fill();
    // hat band
    c2.fillStyle = "#4a4460";
    c2.fillRect(X(-cw * 0.95 + side * 0.04), Z(bz + 0.1), cw * 1.9 * k, 0.04 * k);
  }

  function drawVisitor() {
    const c = ctx!;
    const d = eyeY() - state.y, k = ppm(d);
    const pc = Math.ceil((SPR_W * k) / cellW), pr = Math.ceil((SPR_H * k) / cellH);
    const w = pc * cellW, h = pr * cellH;
    const pw = pc * K, ph = pr * K;
    if (sprite.width !== pw || sprite.height !== ph) {
      sprite.width = pw;
      sprite.height = ph;
      pgrid = makeGrid(pc, pr);
      plum = new Float32Array(pc * pr);
    }
    sctx.setTransform(K / cellW, 0, 0, K / cellH, 0, 0);
    drawFigure(sctx, w, h, k);
    sctx.setTransform(1, 0, 0, 1, 0, 0);
    const data = sctx.getImageData(0, 0, pw, ph).data;
    const avg = new Float32Array(pc * pr * 3);
    for (let r = 0; r < pr; r++) {
      for (let cc = 0; cc < pc; cc++) {
        let R = 0, G = 0, B = 0, A = 0;
        for (let j = 0; j < K; j++) {
          let p = ((r * K + j) * pw + cc * K) * 4;
          for (let i = 0; i < K; i++, p += 4) {
            const a = data[p + 3] / 255;
            R += data[p] * a;
            G += data[p + 1] * a;
            B += data[p + 2] * a;
            A += a;
          }
        }
        const i = r * pc + cc;
        const n = K * K;
        avg[i * 3] = R / n;
        avg[i * 3 + 1] = G / n;
        avg[i * 3 + 2] = B / n;
        plum[i] = ((A / n) * (0.2126 * R + 0.7152 * G + 0.0722 * B)) / Math.max(1, A) / 255;
      }
    }
    const L = (cc: number, r: number) => plum[clamp(r, 0, pr - 1) * pc + clamp(cc, 0, pc - 1)];
    for (let r = 0; r < pr; r++) {
      for (let cc = 0; cc < pc; cc++) {
        const i = r * pc + cc;
        const l = plum[i];
        if (l < 0.05) {
          pgrid.ch[i] = 0;
          continue;
        }
        const gx = -L(cc - 1, r - 1) - 2 * L(cc - 1, r) - L(cc - 1, r + 1) + L(cc + 1, r - 1) + 2 * L(cc + 1, r) + L(cc + 1, r + 1);
        const gy = -L(cc - 1, r - 1) - 2 * L(cc, r - 1) - L(cc + 1, r - 1) + L(cc - 1, r + 1) + 2 * L(cc, r + 1) + L(cc + 1, r + 1);
        const mag = Math.hypot(gx, gy) / 4;
        const g = mag > 0.28 ? edgeChar(gx, gy) : rampChar(PLAYER_RAMP, Math.min(1, l * 1.6));
        pgrid.ch[i] = g.charCodeAt(0);
        const boost = mag > 0.28 ? 1.5 : 1.3;
        pgrid.fg[i] =
          (Math.min(255, Math.round(avg[i * 3] * boost)) << 16) |
          (Math.min(255, Math.round(avg[i * 3 + 1] * boost)) << 8) |
          Math.min(255, Math.round(avg[i * 3 + 2] * boost));
      }
    }
    // position: feet at the visitor's floor point, sprite centred on x
    const x0 = sx(state.x, d) - w / 2, y0 = sy(0, d) - h + 0.12 * k;
    const c0 = Math.round(x0 / cellW), r0 = Math.round(y0 / cellH);
    // clip against pedestals the visitor stands behind
    const clip = occluders;
    const hidden = (cc: number, r: number) => {
      const px = (c0 + cc + 0.5) * cellW, py = (r0 + r + 0.5) * cellH;
      for (const o of clip) if (px >= o.x0 && px <= o.x1 && py >= o.y0 && py <= o.y1) return true;
      return false;
    };
    for (let r = 0; r < pr; r++) {
      for (let cc = 0; cc < pc; cc++) {
        const i = r * pc + cc;
        if (pgrid.ch[i] && hidden(cc, r)) pgrid.ch[i] = 0;
      }
    }
    // a one-cell dark halo so the figure separates from whatever is behind it
    c.fillStyle = "#0c0c0c";
    for (let r = -1; r <= pr; r++) {
      for (let cc = -1; cc <= pc; cc++) {
        let on = false;
        for (let dr = -1; dr <= 1 && !on; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            const rr = r + dr, c2 = cc + dc;
            if (rr < 0 || c2 < 0 || rr >= pr || c2 >= pc) continue;
            if (pgrid.ch[rr * pc + c2]) {
              on = true;
              break;
            }
          }
        }
        if (on) c.fillRect((c0 + cc) * cellW, (r0 + r) * cellH, cellW + 0.5, cellH + 0.5);
      }
    }
    drawGrid(c, pgrid, { cellW, cellH, font, x: c0 * cellW, y: r0 * cellH, gap: 3, quant: 2 });
  }

  /* ---- frame ---- */
  function vignette() {
    const c = ctx!;
    const g = c.createRadialGradient(W / 2, Hh * 0.45, Math.min(W, Hh) * 0.5, W / 2, Hh * 0.45, Math.max(W, Hh) * 0.72);
    g.addColorStop(0, "rgba(12,12,12,0)");
    g.addColorStop(1, "rgba(12,12,12,0.6)");
    c.fillStyle = g;
    c.fillRect(0, 0, W, Hh);
  }

  function render(t: number, now: number, dt: number) {
    const c = ctx!;
    setCamera(dt);
    paintWorld();
    paintArchitecture();
    const nearE = state.near;
    for (const e of map.exhibits) if (e.kind === "wall" || e.kind === "door") paintWallFurniture(e, nearE === e);
    occluders.length = 0;
    for (const e of map.exhibits) {
      if (e.kind !== "case" && e.kind !== "planter") continue;
      paintBox(e);
      if (e.y + e.d > state.y) {
        const dFront = eyeY() - (e.y + e.d);
        occluders.push({ x0: sx(e.x, dFront), y0: sy(e.z1, dFront), x1: sx(e.x + e.w, dFront), y1: sy(0, dFront) });
      }
    }
    for (const m of mounted) m.rect = surfaceRect(m);
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.fillStyle = "#0c0c0c";
    c.fillRect(0, 0, W, Hh);
    drawGrid(c, grid, { cellW, cellH, font, gap: 3, quant: 3 });
    // wall pieces, then floor pieces and the visitor in depth order
    for (const m of mounted) if (m.e.kind === "wall" || m.e.kind === "door") drawExhibit(m, t, now, dt);
    const front = mounted.filter((m) => m.e.kind === "case" || m.e.kind === "planter").sort((a, b) => a.y - b.y);
    let visitorDrawn = false;
    for (const m of front) {
      if (!visitorDrawn && state.y < m.y) {
        drawVisitor();
        visitorDrawn = true;
      }
      drawExhibit(m, t, now, dt);
    }
    if (!visitorDrawn) drawVisitor();
    vignette();
  }

  /* ---- simulation ---- */
  function collides(x: number, y: number) {
    const r = cfg.playerRadius;
    if (x < 0.4 || x > hall.length - 0.4 || y < map.band.yMin || y > map.band.yMax) return true;
    for (const e of map.exhibits) {
      const f = footprint(e);
      if (!f) continue;
      if (x + r > f.x0 && x - r < f.x1 && y + r > f.y0 && y - r < f.y1) return true;
    }
    return false;
  }

  function nearest(): Exhibit | null {
    let best: Exhibit | null = null, bd = 1.7;
    for (const e of map.exhibits) {
      const d = Math.abs(state.x - clamp(state.x, e.x, e.x + e.w));
      const dy = e.kind === "case" || e.kind === "planter" ? Math.max(0, state.y - (e.y + e.d) - 1.4) : Math.max(0, state.y - 2.9);
      const dd = Math.hypot(d, dy);
      if (dd < bd) {
        bd = dd;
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
    vx *= fr;
    vy *= fr;
    const sp = Math.hypot(vx, vy);
    if (sp > cfg.maxSpeed) {
      vx *= cfg.maxSpeed / sp;
      vy *= cfg.maxSpeed / sp;
    }
    const before = { x: state.x, y: state.y, f: state.facing, m: state.moving, n: state.near };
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
    state.moving = moving;
    if (moving) {
      if (Math.abs(vx) >= Math.abs(vy)) state.facing = vx > 0 ? "e" : "w";
      else state.facing = vy > 0 ? "s" : "n";
      walkPhase = (walkPhase + dt * 3.4) % 2;
    } else if (goal && Math.hypot(goal.x - state.x, goal.y - state.y) < 0.2) goal = null;
    state.near = nearest();
    return before.x !== state.x || before.y !== state.y || before.f !== state.facing || before.m !== state.moving || before.n !== state.near;
  }

  function running() {
    return !disposed && intersecting && !document.hidden;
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
    const t0 = performance.now();
    const changed = step(dt);
    render((now - start) / 1000, now, dt);
    const ms = performance.now() - t0;
    frameAvg = frameAvg ? frameAvg * 0.9 + ms * 0.1 : ms;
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

  /* ---- hit testing ---- */
  function exhibitAt(px: number, py: number): Exhibit | null {
    let best: Exhibit | null = null, area = Infinity;
    for (const m of mounted) {
      const r = m.rect;
      const y0 = r.y0;
      let { x0, x1, y1 } = r;
      const e = m.e;
      if (e.kind === "case" || e.kind === "planter") {
        const dFront = eyeY() - (e.y + e.d);
        x0 = Math.min(x0, sx(e.x, dFront));
        x1 = Math.max(x1, sx(e.x + e.w, dFront));
        y1 = Math.max(y1, sy(0, dFront));
      }
      if (px < x0 - 6 || px > x1 + 6 || py < y0 - 6 || py > y1 + 6) continue;
      const a = (x1 - x0) * (y1 - y0);
      if (a < area) {
        area = a;
        best = e;
      }
    }
    return best;
  }
  function floorAt(px: number, py: number): { x: number; y: number } | null {
    const nz = (yh - py) / F;
    if (nz >= 0) return null;
    const d = -cfg.camH / nz;
    if (d > depthWall()) return null;
    const x = cam.x + ((px - W / 2) / F) * d, y = eyeY() - d;
    return { x: clamp(x, 0.4, hall.length - 0.4), y: clamp(y, map.band.yMin, map.band.yMax) };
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
      goal = { x: clamp(x, 0.4, hall.length - 0.4), y: clamp(y, map.band.yMin, map.band.yMax) };
    },
    exhibitAt,
    floorAt,
    frameMs: () => frameAvg,
    state,
  };
}
