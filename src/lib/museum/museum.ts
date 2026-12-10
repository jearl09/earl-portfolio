/**
 * The Play page museum: one room in one-point perspective, drawn as text.
 *
 * The room is painted once as a lit, textured scene (scene.ts) into an
 * offscreen canvas and converted to a glyph grid with a dense ramp, each
 * cell taking its colour from the pixels under it. Structural edges are
 * stroked over it as line glyphs. That grid is cached as a bitmap and
 * re-rendered only when the canvas size changes. Each frame composites the
 * moving parts on top: flickering sconces, the five exhibits (each rendered
 * by its own core at a finer cell), and the ray-marched visitor (visitor.ts),
 * depth-sorted against the things standing on the floor.
 */
import { ASCII_IMAGE_CONFIG, boostColor, createAsciiImageCore, rampChar, type AsciiImageCore } from "../asciiImage";
import { createBlackHoleCore, type BlackHoleCore } from "../blackhole";
import { drawGrid, makeGrid, measureAdvance, monoFamily, scaleRgb, sizeGrid, type GlyphGrid } from "../grid";
import { createHourglassCore, type HourglassCore } from "../hourglass";
import { createMeadowCore, type MeadowCore } from "../meadow";
import { createWingsCore, type WingsCore } from "../wings";
import { CASE_GLASS_H, MUSEUM_MAP, PLANTER_GROWTH, footprints, viewpoint, type Exhibit, type MuseumMap } from "./map";
import { paintScene, type Projector } from "./scene";
import { createVisitor } from "./visitor";

export const MUSEUM_CONFIG = {
  // CSS px per cell for the room; the exhibits draw at their own finer cell.
  cellWidth: 6,
  cellWidthMobile: 7.5,
  exhibitCellWidth: 3,
  exhibitCellWidthMobile: 3.6,
  portraitSrc: "/about-photo.jpeg",
  // Camera: metres behind the room's front opening, eye height, and the
  // share of the canvas height / width the back wall may fill.
  camBack: 11,
  camH: 3.8,
  wallFracH: 0.5,
  wallFracW: 0.84,
  horizon: 0.28,
  // Slight drift of the view toward the visitor, px per metre off centre. 0 under reduced motion.
  drift: 7,
  driftEase: 3,
  // Scene supersample (px per cell side) and the ramp used for the room.
  supersample: 3,
  ramp: ASCII_IMAGE_CONFIG.ramp,
  darkThreshold: 0.025,
  // Visitor movement: acceleration and top speed in m/s, friction per second, body radius.
  accel: 30,
  maxSpeed: 3.2,
  friction: 10,
  playerRadius: 0.3,
  turnRate: 10,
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
  /** True while the visitor is at the black hole doorway. */
  atDoor: boolean;
}

export interface MuseumOptions extends Partial<MuseumConfig> {
  map?: MuseumMap;
  /** Called at most once per frame when position, facing or the nearby exhibit changes. */
  onState?: (s: MuseumState) => void;
  /** The visitor walked into the doorway. */
  onEnterDoor?: () => void;
}

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface MuseumHandle {
  dispose(): void;
  /** Start or stop reading the keyboard. */
  setFocused(on: boolean): void;
  /** Touch / on-screen controls: a direction in [-1, 1]² held until cleared. */
  setAxis(x: number, y: number): void;
  /** Walk to a point (metres); cleared by any key or axis input. */
  walkTo(x: number, y: number): void;
  /** Put the visitor somewhere, standing still. */
  placeAt(x: number, y: number, facing?: Facing): void;
  /** Hide the visitor (while inside the void room). */
  setHidden(on: boolean): void;
  /** The exhibit drawn under a canvas point (CSS px), if any. */
  exhibitAt(px: number, py: number): Exhibit | null;
  /** Floor point under a canvas point (CSS px), or null if the point is not on the floor. */
  floorAt(px: number, py: number): { x: number; y: number } | null;
  /** Screen rect (CSS px) of the doorway opening, for the zoom into the void room. */
  doorRect(): Rect | null;
  /** Smoothed frame time of the last frames, ms of work per frame. */
  frameMs(): number;
  /** The painted (pre-ASCII) room as a PNG data URL, for tuning. */
  scenePng(): string;
  readonly state: MuseumState;
}

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const hash = (i: number, j: number) => {
  let h = (i * 374761393 + j * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

const LINE = 0x8a90a8;
const BASE = 0x5a6080;
const GOLD = 0xd2b060;
const GLASS = 0xa8c0dc;
const STONE_EDGE = 0x8c94b0;
const BRASS_TEXT = 0xf0d890;
const GLOW = 0xff8a30;
const BG = 0x0c0c0c;

export function createMuseum(canvas: HTMLCanvasElement, options: MuseumOptions = {}): MuseumHandle {
  const cfg = { ...MUSEUM_CONFIG, ...options };
  const map = cfg.map ?? MUSEUM_MAP;
  const room = map.room;
  const blocks = footprints(map);
  const ctx = canvas.getContext("2d", { alpha: false });
  const parent = canvas.parentElement ?? document.body;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const family = () => monoFamily(cfg.fontFamily);
  const K = cfg.supersample;

  let W = 0, Hh = 0, dpr = 1, cols = 0, rows = 0, cellW = 6, cellH = 10, font = "", F = 100, yh = 0;
  let padW = 0, sCols = 0, pan = 0;
  let raf = 0, lastNow = 0, start = 0, intersecting = true, disposed = false, resizeTimer = 0, focused = false, hidden = false;
  let frameAvg = 0;
  let L_H = "-", L_V = "|", L_TL = "+", L_TR = "+", L_BL = "+", L_BR = "+", L_DBL = "=";

  /* ---- state ---- */
  const state: MuseumState = { x: map.spawn.x, y: map.spawn.y, facing: "s", moving: false, near: null, atDoor: false };
  let vx = 0, vy = 0, walkPhase = 0, yaw = 0, moveAmt = 0;
  const keys = new Set<string>();
  const axis = { x: 0, y: 0 };
  let goal: { x: number; y: number } | null = null;

  /* ---- camera: fixed eye, the static image pans a little toward the visitor ---- */
  const eyeY = () => room.depth + cfg.camBack;
  const EYE = (): [number, number, number] => [room.w / 2, eyeY(), cfg.camH];
  /** Static-space projection (px into the cached scene bitmap). */
  const P: Projector = {
    px: (x, y) => padW + W / 2 + ((x - room.w / 2) * F) / (eyeY() - y),
    py: (_x, y, z) => yh - ((z - cfg.camH) * F) / (eyeY() - y),
    ppm: (y) => F / (eyeY() - y),
  };
  /** Static px → screen px. */
  const toScreen = (px: number) => px - padW + pan;

  /* ---- the static room ---- */
  const off = document.createElement("canvas");
  const octx = off.getContext("2d", { willReadFrequently: true })!;
  const staticCanvas = document.createElement("canvas");
  const sctx = staticCanvas.getContext("2d")!;
  let sgrid = makeGrid(1, 1);
  interface Flicker {
    c0: number;
    r0: number;
    grid: GlyphGrid;
    seed: number;
  }
  const flickers: Flicker[] = [];
  /** Things standing on the floor that can hide the visitor: static-space rect and the depth of their front face. */
  const occluders: { rect: Rect; yFront: number }[] = [];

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
    const dw = eyeY();
    F = Math.min((cfg.wallFracH * Hh * dw) / room.h, (cfg.wallFracW * W * dw) / room.w);
    yh = Hh * cfg.horizon;
    const padCols = Math.ceil((cfg.drift * room.w * 0.5) / cellW) + 1;
    padW = padCols * cellW;
    sCols = cols + 2 * padCols;
    c.font = font;
    const m = c.measureText("M").width;
    const box = Math.abs(c.measureText("─").width - m) < m * 0.08 && Math.abs(c.measureText("│").width - m) < m * 0.08;
    if (box) {
      L_H = "─"; L_V = "│"; L_TL = "┌"; L_TR = "┐"; L_BL = "└"; L_BR = "┘"; L_DBL = "═";
    } else {
      L_H = "-"; L_V = "|"; L_TL = "+"; L_TR = "+"; L_BL = "+"; L_BR = "+"; L_DBL = "=";
    }
    renderStatic();
    layoutExhibits(advance);
  }

  /* ---- helpers writing into the static grid ---- */
  function put(c: number, r: number, ch: string, color: number) {
    if (c < 0 || r < 0 || c >= sCols || r >= rows) return;
    const i = r * sCols + c;
    sgrid.ch[i] = ch.charCodeAt(0);
    sgrid.fg[i] = color;
  }
  function cellOf(px: number, py: number): [number, number] {
    return [Math.floor(px / cellW), Math.floor(py / cellH)];
  }
  function line(x0: number, y0: number, x1: number, y1: number, color: number, glyph?: string) {
    const [c0, r0] = cellOf(x0, y0), [c1, r1] = cellOf(x1, y1);
    const dc = c1 - c0, dr = r1 - r0;
    const g = glyph ?? (Math.abs(dc) >= 2.5 * Math.abs(dr) ? L_H : Math.abs(dr) >= 2.5 * Math.abs(dc) ? L_V : (dc > 0) === (dr > 0) ? "\\" : "/");
    const n = Math.max(Math.abs(dc), Math.abs(dr));
    for (let k = 0; k <= n; k++) put(Math.round(c0 + (dc * k) / (n || 1)), Math.round(r0 + (dr * k) / (n || 1)), g, color);
  }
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
  function clearRect(x0: number, y0: number, x1: number, y1: number) {
    const [c0, r0] = cellOf(x0, y0), [c1, r1] = cellOf(x1, y1);
    for (let r = Math.max(0, r0); r <= Math.min(rows - 1, r1); r++) for (let c = Math.max(0, c0); c <= Math.min(sCols - 1, c1); c++) sgrid.ch[r * sCols + c] = 0;
  }
  function label(xc: number, y: number, z: number, s: string, color: number) {
    const [cc, rr] = cellOf(P.px(xc, y, z), P.py(xc, y, z));
    const c0 = Math.round(cc - s.length / 2);
    // the plaque's own glyphs are cleared around the text so it stays legible
    for (let k = -1; k <= s.length; k++) for (let r = rr - 1; r <= rr + 1; r++) put(c0 + k, r, " ", 0);
    for (let k = 0; k < s.length; k++) put(c0 + k, rr, s[k], color);
  }

  /** Paint the room, convert it to glyphs, stroke the edges, cache as a bitmap. */
  function renderStatic() {
    const sw = sCols * cellW;
    off.width = sCols * K;
    off.height = rows * K;
    octx.setTransform(K / cellW, 0, 0, K / cellH, 0, 0);
    paintScene(octx, P, map, sw, Hh);
    octx.setTransform(1, 0, 0, 1, 0, 0);
    const data = octx.getImageData(0, 0, off.width, off.height).data;
    sgrid = sizeGrid(null, sCols, rows);
    const n = K * K;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < sCols; c++) {
        let R = 0, G = 0, B = 0;
        for (let j = 0; j < K; j++) {
          let p = ((r * K + j) * off.width + c * K) * 4;
          for (let i = 0; i < K; i++, p += 4) {
            R += data[p];
            G += data[p + 1];
            B += data[p + 2];
          }
        }
        R /= n; G /= n; B /= n;
        const l = (0.2126 * R + 0.7152 * G + 0.0722 * B) / 255;
        const i = r * sCols + c;
        if (l < cfg.darkThreshold) {
          sgrid.ch[i] = 0;
          continue;
        }
        // glyph density follows luminance with a gamma lift; dark surfaces get
        // brighter ink so thin glyphs still read on the black background
        const lift = 1 + 1.3 * (1 - l) * (1 - l);
        const [br, bg, bb] = boostColor(R, G, B, 1.25, lift);
        sgrid.ch[i] = rampChar(cfg.ramp, clamp(Math.pow(Math.min(1, l * 1.2), 0.62) + (hash(c, r) - 0.5) * 0.04, 0, 1)).charCodeAt(0);
        sgrid.fg[i] = (br << 16) | (bg << 8) | bb;
      }
    }
    strokeEdges();
    staticCanvas.width = Math.round(sw * dpr);
    staticCanvas.height = Math.round(Hh * dpr);
    sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    sctx.fillStyle = "#0c0c0c";
    sctx.fillRect(0, 0, sw, Hh);
    drawGrid(sctx, sgrid, { cellW, cellH, font, gap: 3, quant: 3 });
    collectFlickers();
    collectOccluders();
  }

  /** Line glyphs on the main structural edges, frames and plaque text. */
  function strokeEdges() {
    const { w: RW, depth: D, h: RH } = room;
    const px = P.px, py = P.py;
    // back wall corners, ceiling edge and baseboard; side-wall edges toward the viewer
    line(px(0, 0, 0), py(0, 0, 0), px(RW, 0, 0), py(RW, 0, 0), BASE, "_");
    line(px(0, 0, RH), py(0, 0, RH), px(RW, 0, RH), py(RW, 0, RH), LINE);
    for (const x of [0, RW]) {
      line(px(x, 0, 0), py(x, 0, 0), px(x, 0, RH), py(x, 0, RH), LINE);
      line(px(x, 0, RH), py(x, 0, RH), px(x, D, RH), py(x, D, RH), LINE);
      line(px(x, 0, 0), py(x, 0, 0), px(x, D, 0), py(x, D, 0), BASE);
    }
    for (const e of map.exhibits) {
      const cx = e.x + e.w / 2;
      const text = `${e.index}  ${e.title.toUpperCase()}`;
      if (e.kind === "door") {
        clearRect(px(e.x, 0, e.z1), py(e.x, 0, e.z1), px(e.x + e.w, 0, 0), py(e.x + e.w, 0, 0));
        rectLines(px(e.x, 0, e.z1), py(e.x, 0, e.z1), px(e.x + e.w, 0, 0), py(e.x + e.w, 0, 0), STONE_EDGE);
        line(px(e.x - 0.25, 0.55, 0), py(e.x - 0.25, 0.55, 0), px(e.x + e.w + 0.25, 0.55, 0), py(e.x + e.w + 0.25, 0.55, 0), STONE_EDGE, L_DBL);
        label(cx, 0.015, e.z1 + 0.66, text, BRASS_TEXT);
      } else if (e.id === "portrait") {
        clearRect(px(e.x, 0, e.z1), py(e.x, 0, e.z1), px(e.x + e.w, 0, e.z0), py(e.x + e.w, 0, e.z0));
        rectLines(px(e.x, 0, e.z1), py(e.x, 0, e.z1), px(e.x + e.w, 0, e.z0), py(e.x + e.w, 0, e.z0), GOLD);
        rectLines(px(e.x, 0, e.z1), py(e.x, 0, e.z1), px(e.x + e.w, 0, e.z0), py(e.x + e.w, 0, e.z0), scaleRgb(GOLD, 0.7), 1);
        label(cx, 0.015, e.z0 - 0.4, text, BRASS_TEXT);
      } else if (e.id === "wings") {
        label(cx, 0.015, e.z0 - 0.4, text, BRASS_TEXT);
      } else if (e.kind === "case") {
        const yf = e.y + e.d, zt = e.z1 + CASE_GLASS_H;
        // thin glass edges: front rect, back top edge, the four verticals
        rectLines(px(e.x, yf, zt), py(e.x, yf, zt), px(e.x + e.w, yf, e.z1), py(e.x + e.w, yf, e.z1), GLASS);
        line(px(e.x, e.y, zt), py(e.x, e.y, zt), px(e.x + e.w, e.y, zt), py(e.x + e.w, e.y, zt), scaleRgb(GLASS, 0.7));
        line(px(e.x, e.y, zt), py(e.x, e.y, zt), px(e.x, yf, zt), py(e.x, yf, zt), scaleRgb(GLASS, 0.7));
        line(px(e.x + e.w, e.y, zt), py(e.x + e.w, e.y, zt), px(e.x + e.w, yf, zt), py(e.x + e.w, yf, zt), scaleRgb(GLASS, 0.7));
        // one faint reflection streak
        const [c0, r0] = cellOf(px(e.x, yf, zt), py(e.x, yf, zt)), [c1, r1] = cellOf(px(e.x + e.w, yf, e.z1), py(e.x + e.w, yf, e.z1));
        for (let k = 1; k < r1 - r0 - 1; k++) {
          const c = c1 - 1 - Math.round((k / (r1 - r0)) * Math.min(c1 - c0 - 2, (r1 - r0) * 0.5));
          if (c > c0) put(c, r0 + k, "/", scaleRgb(GLASS, 0.5));
        }
        label(cx, yf + 0.001, e.z1 * 0.55, text, BRASS_TEXT);
      } else if (e.kind === "planter") {
        label(cx, e.y + e.d + 0.003, e.z1 * 0.5, text, BRASS_TEXT);
      }
    }
  }

  /** Cells around each sconce, copied so they can be re-drawn with a flicker. */
  function collectFlickers() {
    flickers.length = 0;
    const add = (x: number, y: number, z: number) => {
      const r = 1.5 * P.ppm(y);
      const [c0, r0] = cellOf(P.px(x, y, z) - r, P.py(x, y, z) - r);
      const [c1, r1] = cellOf(P.px(x, y, z) + r, P.py(x, y, z) + r);
      const cc0 = Math.max(0, c0), rr0 = Math.max(0, r0), cc1 = Math.min(sCols - 1, c1), rr1 = Math.min(rows - 1, r1);
      const g = makeGrid(cc1 - cc0 + 1, rr1 - rr0 + 1);
      for (let rr = rr0; rr <= rr1; rr++) {
        for (let c = cc0; c <= cc1; c++) {
          const i = rr * sCols + c, j = (rr - rr0) * g.cols + (c - cc0);
          g.ch[j] = sgrid.ch[i];
          g.fg[j] = sgrid.fg[i];
        }
      }
      flickers.push({ c0: cc0, r0: rr0, grid: g, seed: flickers.length * 17 });
    };
    for (const x of map.sconces.back) add(x, 0, map.sconces.z);
    for (const y of map.sconces.side) {
      add(0, y, map.sconces.z);
      add(room.w, y, map.sconces.z);
    }
  }

  function collectOccluders() {
    occluders.length = 0;
    const px = P.px, py = P.py;
    const add = (x0: number, y0: number, x1: number, y1: number, h: number) => {
      const yf = y1;
      const xs = [px(x0, y0, h), px(x1, y0, h), px(x0, yf, 0), px(x1, yf, 0)];
      occluders.push({ rect: { x0: Math.min(...xs), y0: py(x0, y0, h), x1: Math.max(...xs), y1: py(x0, yf, 0) }, yFront: yf });
    };
    for (const e of map.exhibits) if (e.kind === "case" || e.kind === "planter") add(e.x, e.y, e.x + e.w, e.y + e.d, e.z1);
    const b = map.bench;
    add(b.x - b.w / 2, b.y, b.x + b.w / 2, b.y + b.d, b.h);
    for (const pair of map.posts) for (const p of pair) add(p.x - 0.14, p.y - 0.05, p.x + 0.14, p.y + 0.05, 1.12);
  }

  /* ---- the exhibits: each core renders into its own fine grid ---- */
  interface Mounted {
    e: Exhibit;
    grid: GlyphGrid;
    cols: number;
    rows: number;
    x0: number;
    x1: number;
    z0: number;
    z1: number;
    y: number;
    yFront: number;
    dark: number;
    gain: number;
    rect: Rect;
    render(t: number, now: number, dt: number): void;
  }
  const mounted: Mounted[] = [];
  let exCellW = 3, exCellH = 5, exFont = "";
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
        x0 = e.x + 0.06; x1 = e.x + e.w - 0.06; z0 = e.z1 + 0.03; z1 = e.z1 + CASE_GLASS_H - 0.08; y = e.y + e.d * 0.5;
      } else if (e.kind === "planter") {
        x0 = e.x + 0.1; x1 = e.x + e.w - 0.1; z0 = e.z1 - 0.3; z1 = e.z1 + PLANTER_GROWTH; y = e.y + e.d * 0.45;
      } else if (e.kind === "wall") {
        x0 = e.x + 0.04; x1 = e.x + e.w - 0.04; z0 = e.z0 + 0.04; z1 = e.z1 - 0.04; y = 0.02;
      } else {
        y = 0.03; dark = 0.02;
      }
      const k = P.ppm(y);
      const c = Math.max(8, Math.round(((x1 - x0) * k) / exCellW));
      const r = Math.max(6, Math.round(((z1 - z0) * k) / exCellH));
      const g = makeGrid(c, r);
      const m: Mounted = { e, grid: g, cols: c, rows: r, x0, x1, z0, z1, y, yFront: e.y + e.d, dark, gain: 1, rect: { x0: 0, y0: 0, x1: 0, y1: 0 }, render: () => {} };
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
        m.gain = 1.25;
        meadow ??= createMeadowCore({ horizon: 0.5, starDensity: 0, bladesRange: [160, 280], flowersRange: [26, 40] });
        meadow.resize(c, r, exCellW, exCellH, 0.5);
        m.render = (t) => {
          if (state.near === e) {
            const u = clamp((state.x - x0) / (x1 - x0), 0, 1);
            meadow!.setRepel(u * gw, gh, gw * 0.22);
          } else meadow!.setRepel(0, 0, 0);
          meadow!.render(g, t, reducedMotion.matches);
        };
      } else if (e.id === "wings") {
        m.gain = 1.7;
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

  /** Screen rect of a mounted surface. */
  function surfaceRect(m: Mounted): Rect {
    return { x0: toScreen(P.px(m.x0, m.y, 0)), y0: P.py(m.x0, m.y, m.z1), x1: toScreen(P.px(m.x1, m.y, 0)), y1: P.py(m.x0, m.y, m.z0) };
  }

  function drawExhibit(m: Mounted, t: number, now: number, dt: number) {
    const c = ctx!;
    const r = m.rect;
    if (r.x1 < 0 || r.x0 > W || r.y1 < 0 || r.y0 > Hh) return;
    m.render(t, now, dt);
    // near-black cells are transparent so the room shows through
    const g = m.grid, n = m.cols * m.rows, lim = m.dark * 255 * 3;
    for (let i = 0; i < n; i++) {
      if (!g.ch[i]) continue;
      const f = g.fg[i];
      if (((f >> 16) & 255) + ((f >> 8) & 255) + (f & 255) < lim) g.ch[i] = 0;
      else if (m.gain !== 1) g.fg[i] = scaleRgb(f, m.gain);
    }
    const gw = m.cols * exCellW, gh = m.rows * exCellH;
    c.setTransform((dpr * (r.x1 - r.x0)) / gw, 0, 0, (dpr * (r.y1 - r.y0)) / gh, r.x0 * dpr, r.y0 * dpr);
    drawGrid(c, g, { cellW: exCellW, cellH: exCellH, font: exFont, gap: 4, quant: 3 });
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  /* ---- the visitor ---- */
  const visitor = createVisitor();
  let tmp = makeGrid(1, 1);

  function drawVisitor(t: number) {
    if (hidden) return;
    const c = ctx!;
    const spr = visitor.render(
      { eye: EYE(), cx: padW + W / 2, yh, F, cellW, cellH },
      { x: state.x, y: state.y, yaw, phase: walkPhase, moving: moveAmt, t, reduced: reducedMotion.matches }
    );
    const { grid: g, cols: pc, rows: pr } = spr;
    const sx0 = toScreen(spr.c0 * cellW), sy0 = spr.r0 * cellH;
    // soft shadow ellipse at the feet
    const k = P.ppm(state.y);
    const fx = toScreen(P.px(state.x, state.y, 0)), fy = P.py(state.x, state.y, 0);
    c.save();
    c.translate(fx, fy);
    c.scale(1, 0.32);
    const sg = c.createRadialGradient(0, 0, 0, 0, 0, 0.5 * k);
    sg.addColorStop(0, "rgba(0,0,0,0.75)");
    sg.addColorStop(1, "rgba(0,0,0,0)");
    c.fillStyle = sg;
    c.beginPath();
    c.arc(0, 0, 0.5 * k, 0, Math.PI * 2);
    c.fill();
    c.restore();
    // a one-cell dark halo
    c.fillStyle = "#0c0c0c";
    for (let r = -1; r <= pr; r++) {
      for (let cc = -1; cc <= pc; cc++) {
        let on = false;
        for (let dr = -1; dr <= 1 && !on; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            const rr = r + dr, c2 = cc + dc;
            if (rr < 0 || c2 < 0 || rr >= pr || c2 >= pc) continue;
            if (g.ch[rr * pc + c2]) {
              on = true;
              break;
            }
          }
        }
        if (on) c.fillRect(sx0 + cc * cellW, sy0 + r * cellH, cellW + 0.5, cellH + 0.5);
      }
    }
    drawGrid(c, g, { cellW, cellH, font, x: sx0, y: sy0, gap: 3, quant: 2 });
    // things standing in front of the visitor cover it again
    for (const o of occluders) {
      if (o.yFront <= state.y) continue;
      const ox0 = toScreen(o.rect.x0), ox1 = toScreen(o.rect.x1);
      if (ox1 < sx0 || ox0 > sx0 + pc * cellW || o.rect.y1 < sy0 || o.rect.y0 > sy0 + pr * cellH) continue;
      const x0 = Math.max(ox0, sx0 - cellW), x1 = Math.min(ox1, sx0 + (pc + 1) * cellW);
      const y0 = Math.max(o.rect.y0, sy0 - cellH), y1 = Math.min(o.rect.y1, sy0 + (pr + 1) * cellH);
      if (x1 <= x0 || y1 <= y0) continue;
      const sx = (x0 - pan + padW) * dpr, sy = y0 * dpr;
      c.drawImage(staticCanvas, sx, sy, (x1 - x0) * dpr, (y1 - y0) * dpr, x0, y0, x1 - x0, y1 - y0);
    }
  }

  /* ---- frame ---- */
  function drawText(sxc: number, syc: number, s: string, color: number) {
    const c = ctx!;
    tmp = sizeGrid(tmp, s.length, 1);
    for (let k = 0; k < s.length; k++) {
      tmp.ch[k] = s.charCodeAt(k);
      tmp.fg[k] = color;
    }
    const x0 = Math.round((sxc - (s.length * cellW) / 2) / cellW) * cellW;
    const y0 = Math.round(syc / cellH) * cellH;
    c.fillStyle = "#0c0c0c";
    c.fillRect(x0 - cellW, y0, (s.length + 2) * cellW, cellH);
    drawGrid(c, tmp, { cellW, cellH, font, x: x0, y: y0, gap: 2, quant: 0 });
  }

  function render(t: number, now: number, dt: number) {
    const c = ctx!;
    // the view drifts a little toward the visitor
    const want = reducedMotion.matches ? 0 : -(state.x - room.w / 2) * cfg.drift;
    pan += (want - pan) * (reducedMotion.matches ? 1 : 1 - Math.exp(-cfg.driftEase * dt));
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.fillStyle = "#0c0c0c";
    c.fillRect(0, 0, W, Hh);
    c.drawImage(staticCanvas, 0, 0, staticCanvas.width, staticCanvas.height, pan - padW, 0, sCols * cellW, Hh);
    // sconces flicker
    if (!reducedMotion.matches) {
      for (const f of flickers) {
        const g = f.grid;
        const k = 1 + 0.09 * Math.sin(t * 7.3 + f.seed) * Math.sin(t * 2.1 + f.seed * 0.7) + 0.05 * Math.sin(t * 13 + f.seed);
        const x0 = toScreen(f.c0 * cellW), y0 = f.r0 * cellH;
        c.fillStyle = "#0c0c0c";
        c.fillRect(x0, y0, g.cols * cellW, g.rows * cellH);
        const n = g.cols * g.rows;
        tmp = sizeGrid(tmp, g.cols, g.rows);
        for (let i = 0; i < n; i++) {
          tmp.ch[i] = g.ch[i];
          tmp.fg[i] = scaleRgb(g.fg[i], k);
        }
        drawGrid(c, tmp, { cellW, cellH, font, x: x0, y: y0, gap: 3, quant: 3 });
      }
    }
    for (const m of mounted) m.rect = surfaceRect(m);
    // wall pieces first, then floor pieces and the visitor in depth order
    for (const m of mounted) if (m.e.kind === "wall" || m.e.kind === "door") drawExhibit(m, t, now, dt);
    if (state.atDoor && !hidden) {
      const d = map.exhibits.find((e) => e.kind === "door")!;
      drawText(toScreen(P.px(d.x + d.w / 2, 0, 0)), P.py(0, 0, d.z1) - 2.6 * cellH, "[E] enter", GLOW);
    }
    const front = mounted.filter((m) => m.e.kind === "case" || m.e.kind === "planter").sort((a, b) => a.yFront - b.yFront);
    let visitorDrawn = false;
    for (const m of front) {
      if (!visitorDrawn && state.y < m.yFront) {
        drawVisitor(t);
        visitorDrawn = true;
      }
      drawExhibit(m, t, now, dt);
    }
    if (!visitorDrawn) drawVisitor(t);
  }

  /* ---- simulation ---- */
  function collides(x: number, y: number) {
    const r = cfg.playerRadius;
    const b = map.band;
    if (x < b.xMin || x > b.xMax || y < b.yMin || y > b.yMax) return true;
    for (const f of blocks) if (x + r > f.x0 && x - r < f.x1 && y + r > f.y0 && y - r < f.y1) return true;
    return false;
  }

  function nearest(): Exhibit | null {
    let best: Exhibit | null = null, bd = 1.9;
    for (const e of map.exhibits) {
      const dx = state.x - clamp(state.x, e.x, e.x + e.w);
      let dy: number;
      if (e.kind === "case" || e.kind === "planter") dy = state.y - clamp(state.y, e.y, e.y + e.d);
      else dy = Math.max(0, state.y - 1.4);
      const dd = Math.hypot(dx, dy);
      if (dd < bd) {
        bd = dd;
        best = e;
      }
    }
    return best;
  }

  function step(dt: number) {
    let ix = axis.x, iy = axis.y;
    if (focused && !hidden) {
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
    const before = { x: state.x, y: state.y, f: state.facing, m: state.moving, n: state.near, d: state.atDoor };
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
    moveAmt += ((moving ? 1 : 0) - moveAmt) * (1 - Math.exp(-8 * dt));
    if (moving) {
      if (Math.abs(vx) >= Math.abs(vy)) state.facing = vx > 0 ? "e" : "w";
      else state.facing = vy > 0 ? "s" : "n";
      // turn smoothly toward the velocity
      const want = Math.atan2(vx, vy);
      let d = want - yaw;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      yaw += d * (1 - Math.exp(-cfg.turnRate * dt));
      walkPhase = (walkPhase + dt * 3.6) % 2;
    } else if (goal && Math.hypot(goal.x - state.x, goal.y - state.y) < 0.2) goal = null;
    state.near = nearest();
    const door = map.exhibits.find((e) => e.kind === "door");
    state.atDoor = !!door && state.x > door.x - 0.3 && state.x < door.x + door.w + 0.3 && state.y < 3.2;
    // walking into the doorway enters it
    if (state.atDoor && iy < 0 && state.y <= map.band.yMin + 0.02 && !hidden) cfg.onEnterDoor?.();
    return before.x !== state.x || before.y !== state.y || before.f !== state.facing || before.m !== state.moving || before.n !== state.near || before.d !== state.atDoor;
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
        const yf = e.y + e.d;
        x0 = Math.min(x0, toScreen(P.px(e.x, yf, 0)));
        x1 = Math.max(x1, toScreen(P.px(e.x + e.w, yf, 0)));
        y1 = Math.max(y1, P.py(e.x, yf, 0));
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
    if (d > eyeY()) return null;
    const sx = px - pan + padW;
    const x = room.w / 2 + ((sx - padW - W / 2) / F) * d, y = eyeY() - d;
    return { x: clamp(x, map.band.xMin, map.band.xMax), y: clamp(y, map.band.yMin, map.band.yMax) };
  }
  function doorRect(): Rect | null {
    const d = map.exhibits.find((e) => e.kind === "door");
    if (!d) return null;
    return { x0: toScreen(P.px(d.x, 0, 0)), y0: P.py(d.x, 0, d.z1), x1: toScreen(P.px(d.x + d.w, 0, 0)), y1: P.py(d.x, 0, 0) };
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
      goal = { x: clamp(x, map.band.xMin, map.band.xMax), y: clamp(y, map.band.yMin, map.band.yMax) };
    },
    placeAt(x, y, facing = "s") {
      state.x = clamp(x, map.band.xMin, map.band.xMax);
      state.y = clamp(y, map.band.yMin, map.band.yMax);
      vx = vy = 0;
      goal = null;
      keys.clear();
      state.facing = facing;
      yaw = facing === "s" ? 0 : facing === "n" ? Math.PI : facing === "e" ? Math.PI / 2 : -Math.PI / 2;
      state.near = nearest();
      state.atDoor = false;
      cfg.onState?.(state);
    },
    setHidden(on) {
      hidden = on;
      if (on) keys.clear();
    },
    exhibitAt,
    floorAt,
    doorRect,
    frameMs: () => frameAvg,
    scenePng: () => off.toDataURL(),
    state,
  };
}

export { viewpoint };
