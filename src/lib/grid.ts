/* ==========================================================================
   grid.ts — the character grid every ASCII piece renders into.

   A GlyphGrid is cols × rows cells; each cell holds a character code (0 =
   empty, paints nothing) and a packed 0xRRGGBB colour. Renderers fill a grid
   without touching the DOM, so the same piece can draw a page-sized canvas
   or a small rectangle inside another grid (the museum). drawGrid() paints a
   grid onto a 2D canvas, batching cells into one fillText per colour run.
   ========================================================================== */

export interface GlyphGrid {
  cols: number;
  rows: number;
  /** UTF-16 code per cell; 0 means empty. */
  ch: Uint16Array;
  /** 0xRRGGBB per cell. */
  fg: Uint32Array;
}

export function makeGrid(cols: number, rows: number): GlyphGrid {
  const n = Math.max(0, cols * rows);
  return { cols, rows, ch: new Uint16Array(n), fg: new Uint32Array(n) };
}

/** Reallocate only when the size changes; otherwise clear in place. */
export function sizeGrid(g: GlyphGrid | null, cols: number, rows: number): GlyphGrid {
  if (g && g.cols === cols && g.rows === rows) {
    g.ch.fill(0);
    return g;
  }
  return makeGrid(cols, rows);
}

export function clearGrid(g: GlyphGrid) {
  g.ch.fill(0);
}

const clamp255 = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v) | 0;

/** Pack r, g, b (0..255, any float) into 0xRRGGBB. */
export function rgb(r: number, g: number, b: number) {
  return (clamp255(r) << 16) | (clamp255(g) << 8) | clamp255(b);
}

/** Scale a packed colour by k (0..1+), clamped. */
export function scaleRgb(c: number, k: number) {
  return rgb(((c >> 16) & 255) * k, ((c >> 8) & 255) * k, (c & 255) * k);
}

/** Alpha-blend a packed colour over a background, as text at that opacity would look. */
export function overRgb(c: number, bg: number, alpha: number) {
  const a = alpha < 0 ? 0 : alpha > 1 ? 1 : alpha;
  const mix = (x: number, y: number) => y + (x - y) * a;
  return rgb(mix((c >> 16) & 255, (bg >> 16) & 255), mix((c >> 8) & 255, (bg >> 8) & 255), mix(c & 255, bg & 255));
}

/** Copy every non-empty cell of src into dst with its top-left at (x0, y0). Cells off the grid are skipped. */
export function blit(src: GlyphGrid, dst: GlyphGrid, x0: number, y0: number) {
  const c0 = Math.max(0, -x0), c1 = Math.min(src.cols, dst.cols - x0);
  const r0 = Math.max(0, -y0), r1 = Math.min(src.rows, dst.rows - y0);
  for (let r = r0; r < r1; r++) {
    const sb = r * src.cols, db = (r + y0) * dst.cols + x0;
    for (let c = c0; c < c1; c++) {
      const ch = src.ch[sb + c];
      if (!ch) continue;
      dst.ch[db + c] = ch;
      dst.fg[db + c] = src.fg[sb + c];
    }
  }
}

/* ---------- fonts ---------- */

/** The site's monospace family (the --font-mono token) unless one is given. */
export function monoFamily(fontFamily: string | null | undefined) {
  return fontFamily ?? (getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim() || '"Space Mono", monospace');
}

/** Glyph advance / font size for a family, measured once on any 2D context. */
export function measureAdvance(ctx: CanvasRenderingContext2D, family: string) {
  ctx.font = `100px ${family}`;
  const w = ctx.measureText("M").width;
  return w > 0 ? w / 100 : 0.6;
}

/** Resolve any CSS colour (hsl(), var tokens already substituted, names) to packed RGB via the canvas parser. */
export function cssRgb(ctx: CanvasRenderingContext2D, css: string, fallback: number) {
  try {
    ctx.fillStyle = "#000";
    ctx.fillStyle = css;
    const v = ctx.fillStyle as string;
    if (v[0] === "#" && v.length >= 7) return parseInt(v.slice(1, 7), 16);
    const m = v.match(/[\d.]+/g);
    if (m && m.length >= 3) return rgb(Number(m[0]), Number(m[1]), Number(m[2]));
  } catch {
    /* fall through */
  }
  return fallback;
}

/* ---------- drawing ---------- */

export interface DrawOptions {
  cellW: number;
  cellH: number;
  /** Canvas font string; the caller measured the cells against it. */
  font: string;
  /** CSS px offset of the grid's top-left on the canvas. */
  x?: number;
  y?: number;
  /** Empty cells a colour run may bridge with spaces before it is split into another fillText. */
  gap?: number;
  /** Bits dropped per channel when grouping colours (3 → 32 levels). Fewer groups, fewer fillStyle changes. */
  quant?: number;
}

/**
 * Paint a grid. Cells are grouped by (quantised) colour and by row into runs
 * so the call count is close to rows × distinct colours, not one per glyph.
 * The context's transform should already map CSS px to device px.
 */
export function drawGrid(ctx: CanvasRenderingContext2D, g: GlyphGrid, o: DrawOptions) {
  const { cols, rows, ch, fg } = g;
  const GAP = o.gap ?? 4;
  const Q = o.quant ?? 3;
  const mask = (0xff >> Q) << Q;
  const qmask = (mask << 16) | (mask << 8) | mask;
  const ox = o.x ?? 0, oy = o.y ?? 0;
  ctx.font = o.font;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  const runs = new Map<number, string[]>();
  const open = new Map<number, { x: number; last: number; s: string }>();
  for (let r = 0; r < rows; r++) {
    const base = r * cols;
    const y = oy + (r + 0.5) * o.cellH;
    open.clear();
    for (let c = 0; c < cols; c++) {
      const code = ch[base + c];
      if (!code) continue;
      const key = fg[base + c] & qmask;
      const glyph = String.fromCharCode(code);
      const run = open.get(key);
      if (run && c - run.last <= GAP) {
        run.s += " ".repeat(c - run.last - 1) + glyph;
        run.last = c;
      } else {
        if (run) push(runs, key, run.x, y, run.s, o.cellW, ox);
        open.set(key, { x: c, last: c, s: glyph });
      }
    }
    for (const [key, run] of open) push(runs, key, run.x, y, run.s, o.cellW, ox);
  }
  for (const [key, list] of runs) {
    ctx.fillStyle = `rgb(${(key >> 16) & 255},${(key >> 8) & 255},${key & 255})`;
    for (let i = 0; i < list.length; i += 3) ctx.fillText(list[i + 2], Number(list[i]), Number(list[i + 1]));
  }
}

function push(runs: Map<number, string[]>, key: number, col: number, y: number, s: string, cellW: number, ox: number) {
  let list = runs.get(key);
  if (!list) runs.set(key, (list = []));
  list.push(String(ox + col * cellW), String(y), s);
}
