/* ==========================================================================
   asciiImage.ts — renders an <img> as coloured text characters on a canvas.
   Plain TypeScript, no dependencies. The React wrapper is
   components/AsciiImage.tsx; this file owns sampling, edges and drawing.
   ========================================================================== */

import { drawGrid, makeGrid, measureAdvance, monoFamily, rgb, sizeGrid, type GlyphGrid } from "./grid";

export const ASCII_IMAGE_CONFIG = {
  // Target character cell width in CSS px on desktop. Cell height follows the
  // font's advance ratio so glyphs are not squashed. 6–7px is detailed.
  cellWidth: 6.5,
  // Cell width under 768px; fewer cells keep phones quick.
  cellWidthMobile: 8,
  // Density ramp, dark → bright. Index is picked by cell brightness.
  ramp: " .'`^,:;Il!i~+_-?][}{1)(|/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$",
  // Colour boosts so the photo's colours pop on the dark page.
  saturationBoost: 1.35,
  brightnessBoost: 1.2,
  // Sobel edge pass. Strength scales the response; cells above the threshold
  // use directional characters ( | / - \ _ ) instead of the density ramp.
  edgeStrength: 1.0,
  edgeThreshold: 0.32,
  // Cells darker than this (0..1 luminance) are left empty so they blend in.
  darkThreshold: 0.07,
  // Intro "decode" sweep length in ms, top to bottom, played once on scroll-in.
  introDuration: 1200,
  // Cursor radius in CSS px within which characters scramble and settle back.
  hoverRadius: 60,
  // How long a hovered cell scrambles before settling, in ms.
  hoverSettle: 320,
  // Zoom into the centre of the image: 1 shows the whole cover crop, 2 shows the middle half.
  zoom: 1,
  // Play the decode intro when the image scrolls into view. false draws it at once.
  intro: true,
  // Scramble characters near the cursor. false makes the render fully static.
  hover: true,
  // Twinkle: fraction of drawn cells that sparkle each tick (0 = static image).
  // Keeps a slow animation loop running while the canvas is on screen.
  twinkle: 0,
  // Cap on devicePixelRatio so retina stays sharp without 3x fill cost.
  maxDpr: 2,
  // Canvas font. null reads the site's --font-mono token (Space Mono).
  fontFamily: null as string | null,
};

export type AsciiImageConfig = typeof ASCII_IMAGE_CONFIG;

/* ---------- pure helpers (exported for tests) ---------- */

export function clamp(v: number, lo: number, hi: number) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function hash2(i: number, j: number) {
  let h = (i * 374761393 + j * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Rec. 601 luminance in 0..1 from 0..255 channels. */
export function luminance(r: number, g: number, b: number) {
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}

/** Character from the ramp for a 0..1 brightness. */
export function rampChar(ramp: string, level: number) {
  return ramp[clamp(Math.round(clamp(level, 0, 1) * (ramp.length - 1)), 0, ramp.length - 1)];
}

/**
 * Directional character for a Sobel gradient (gx, gy), y down. The stroke
 * runs perpendicular to the gradient: a horizontal gradient is a vertical edge.
 */
export function edgeChar(gx: number, gy: number) {
  const ax = Math.abs(gx);
  const ay = Math.abs(gy);
  if (ax > ay * 2.4) return "|";
  if (ay > ax * 2.4) return gy > 0 ? "_" : "-";
  return gx * gy > 0 ? "/" : "\\";
}

/** Saturation and brightness boost around the channel mean, clamped. */
export function boostColor(r: number, g: number, b: number, sat: number, bright: number): [number, number, number] {
  const m = (r + g + b) / 3;
  return [
    clamp((m + (r - m) * sat) * bright, 0, 255),
    clamp((m + (g - m) * sat) * bright, 0, 255),
    clamp((m + (b - m) * sat) * bright, 0, 255),
  ];
}


/* ---------- core: renders into any grid ---------- */

export interface AsciiImageOptions extends Partial<AsciiImageConfig> {
  /** Called when the image cannot load or the canvas cannot render. */
  onError?: (err: unknown) => void;
}

export interface AsciiImageCore {
  /** Load the image. Resolves once cells can be sampled. */
  load(): Promise<void>;
  readonly ready: boolean;
  /** Grid size and CSS px per cell (the aspect sets the cover crop), then re-sample the image. */
  resize(cols: number, rows: number, cellW: number, cellH: number): void;
  /** Start the top-to-bottom decode sweep at `now` (ms). */
  startIntro(now: number): void;
  /** Scramble a ripple of cells within `radius` px of (x, y) in grid px. Returns true if any cell was touched. */
  ripple(x: number, y: number, radius: number, now: number): boolean;
  /** Light a random fraction of drawn cells so they flare and settle. */
  sprinkle(now: number, fraction: number): void;
  /** Fill `g` for `now` (ms). Returns true while anything is still animating. */
  render(g: GlyphGrid, now: number): boolean;
}

/**
 * The image renderer without a page canvas: sampling, Sobel edges and the
 * scramble animation state written into a GlyphGrid. createAsciiImage()
 * wraps it for a canvas that fills its parent; the museum frames it.
 */
export function createAsciiImageCore(src: string, options: Partial<AsciiImageConfig> = {}): AsciiImageCore {
  const cfg = { ...ASCII_IMAGE_CONFIG, ...options };
  const sampler = document.createElement("canvas");
  const sctx = sampler.getContext("2d", { willReadFrequently: true });
  let image: HTMLImageElement | null = null;
  let cols = 0, rows = 0, cellW = 1, cellH = 1;
  let codes = new Uint16Array(0);
  let colors = new Uint32Array(0);
  let cellLevels = new Float32Array(0);
  // ms timestamps at which each cell starts/stops scrambling
  let scrambleFrom = new Float64Array(0);
  let scrambleTo = new Float64Array(0);
  let introPlayed = false;
  const rampCodes = Array.from(cfg.ramp, (c) => c.charCodeAt(0));

  let loading: Promise<void> | null = null;
  function load() {
    if (!loading) {
      loading = new Promise<void>((resolve, reject) => {
        const img = new Image();
        img.decoding = "async";
        img.onload = () => {
          image = img;
          if (cols) analyse();
          resolve();
        };
        img.onerror = () => reject(new Error(`image failed to load: ${src}`));
        img.src = src;
      });
    }
    return loading;
  }

  function resize(c: number, r: number, cw: number, chh: number) {
    cols = Math.max(1, c);
    rows = Math.max(1, r);
    cellW = cw;
    cellH = chh;
    analyse();
  }

  /** Sample the image at one pixel per cell (cover crop), then classify cells. */
  function analyse() {
    const n = cols * rows;
    codes = new Uint16Array(n);
    colors = new Uint32Array(n);
    cellLevels = new Float32Array(n);
    scrambleFrom = new Float64Array(n);
    scrambleTo = new Float64Array(n);
    if (!image || !sctx) return;
    sampler.width = cols;
    sampler.height = rows;
    const boxAspect = (cols * cellW) / (rows * cellH);
    const imgAspect = image.naturalWidth / image.naturalHeight;
    let sw = image.naturalWidth;
    let sh = image.naturalHeight;
    if (imgAspect > boxAspect) sw = sh * boxAspect;
    else sh = sw / boxAspect;
    const z = Math.max(1, cfg.zoom);
    sw /= z;
    sh /= z;
    const sx = (image.naturalWidth - sw) / 2;
    const sy = (image.naturalHeight - sh) / 2;
    sctx.imageSmoothingEnabled = true;
    sctx.imageSmoothingQuality = "high";
    sctx.clearRect(0, 0, cols, rows);
    sctx.drawImage(image, sx, sy, sw, sh, 0, 0, cols, rows);
    const data = sctx.getImageData(0, 0, cols, rows).data;
    const lum = new Float32Array(n);
    for (let i = 0; i < n; i++) lum[i] = luminance(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
    const L = (x: number, y: number) => lum[clamp(y, 0, rows - 1) * cols + clamp(x, 0, cols - 1)];
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const i = y * cols + x;
        const [r, g, b] = boostColor(data[i * 4], data[i * 4 + 1], data[i * 4 + 2], cfg.saturationBoost, cfg.brightnessBoost);
        const level = clamp(lum[i] * cfg.brightnessBoost, 0, 1);
        cellLevels[i] = level;
        if (level < cfg.darkThreshold) continue;
        // Sobel on cell luminance.
        const gx = -L(x - 1, y - 1) - 2 * L(x - 1, y) - L(x - 1, y + 1) + L(x + 1, y - 1) + 2 * L(x + 1, y) + L(x + 1, y + 1);
        const gy = -L(x - 1, y - 1) - 2 * L(x, y - 1) - L(x + 1, y - 1) + L(x - 1, y + 1) + 2 * L(x, y + 1) + L(x + 1, y + 1);
        const mag = (Math.hypot(gx, gy) / 4) * cfg.edgeStrength;
        const isEdge = mag > cfg.edgeThreshold;
        codes[i] = (isEdge ? edgeChar(gx, gy) : rampChar(cfg.ramp, level)).charCodeAt(0);
        const k = isEdge ? 1.15 : 1;
        colors[i] = rgb(r * k, g * k, b * k);
      }
    }
  }

  function startIntro(now: number) {
    introPlayed = true;
    const n = cols * rows;
    for (let i = 0; i < n; i++) {
      const row = Math.floor(i / cols);
      const sweep = (row / Math.max(1, rows - 1)) * cfg.introDuration * 0.75;
      scrambleFrom[i] = now;
      scrambleTo[i] = now + sweep + cfg.introDuration * 0.25 * hash2(i, 7);
    }
  }

  function ripple(mx: number, my: number, R: number, now: number) {
    const c0 = Math.max(0, Math.floor((mx - R) / cellW));
    const c1 = Math.min(cols - 1, Math.ceil((mx + R) / cellW));
    const r0 = Math.max(0, Math.floor((my - R) / cellH));
    const r1 = Math.min(rows - 1, Math.ceil((my + R) / cellH));
    let touched = false;
    for (let row = r0; row <= r1; row++) {
      for (let col = c0; col <= c1; col++) {
        const d = Math.hypot((col + 0.5) * cellW - mx, (row + 0.5) * cellH - my);
        if (d > R) continue;
        const i = row * cols + col;
        if (!codes[i]) continue;
        // Ripple: cells further from the cursor start a little later.
        const from = now + (d / R) * 120;
        if (now >= scrambleTo[i] || scrambleFrom[i] > now) {
          scrambleFrom[i] = from;
          scrambleTo[i] = from + cfg.hoverSettle;
          touched = true;
        }
      }
    }
    return touched;
  }

  function sprinkle(now: number, fraction: number) {
    const n = cols * rows;
    const want = Math.max(1, Math.round(fraction * n));
    for (let k = 0, tries = 0; k < want && tries < want * 4; tries++) {
      const i = (Math.random() * n) | 0;
      if (!codes[i] || now < scrambleTo[i]) continue;
      scrambleFrom[i] = now;
      scrambleTo[i] = now + 200 + Math.random() * 600;
      k++;
    }
  }

  const DIM = 0x0c0c0c;
  function render(g: GlyphGrid, now: number) {
    const n = cols * rows;
    const tick = Math.floor(now / 50);
    const rm = rampCodes.length - 1;
    let animating = false;
    for (let i = 0; i < n; i++) {
      const code = codes[i];
      if (!code) {
        g.ch[i] = 0;
        continue;
      }
      if (now < scrambleFrom[i]) {
        animating = true; // not started yet: draw final, keep looping
        g.ch[i] = code;
        g.fg[i] = colors[i];
      } else if (now < scrambleTo[i]) {
        animating = true;
        // Scrambling: random glyph of similar density, slightly dimmed (full when twinkling).
        const j = hash2(i, tick);
        const bias = cfg.twinkle > 0 && introPlayed ? 10 : 0;
        g.ch[i] = rampCodes[clamp(Math.round(cellLevels[i] * rm + (j - 0.5) * 24 + bias), 1, rm)];
        g.fg[i] = bias ? colors[i] : blend(colors[i], DIM, 0.7);
      } else {
        g.ch[i] = code;
        g.fg[i] = colors[i];
      }
    }
    return animating;
  }

  return {
    load,
    resize,
    startIntro,
    ripple,
    sprinkle,
    render,
    get ready() {
      return !!image;
    },
  };
}

function blend(c: number, bg: number, a: number) {
  const m = (x: number, y: number) => y + (x - y) * a;
  return rgb(m((c >> 16) & 255, (bg >> 16) & 255), m((c >> 8) & 255, (bg >> 8) & 255), m(c & 255, bg & 255));
}

/* ---------- canvas wrapper ---------- */

/**
 * Mount the renderer on a canvas that fills its parent. The image is drawn
 * object-fit: cover, like the <img> it replaces. Returns a dispose().
 */
export function createAsciiImage(canvas: HTMLCanvasElement, src: string, options: AsciiImageOptions = {}) {
  const cfg = { ...ASCII_IMAGE_CONFIG, ...options };
  const ctx = canvas.getContext("2d", { alpha: true });
  if (!ctx) {
    options.onError?.(new Error("2d context unavailable"));
    return () => {};
  }
  const core = createAsciiImageCore(src, options);
  const parent = canvas.parentElement ?? canvas;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const noHover = window.matchMedia("(hover: none)");

  let disposed = false;
  let width = 0, height = 0, dpr = 1, cols = 0, rows = 0, cellW = 0, cellH = 0, font = "";
  let grid = makeGrid(0, 0);
  let raf = 0, lastDraw = 0, lastTwinkle = 0, onScreen = true, introPlayed = false, introPending = false, resizeTimer = 0;
  const family = () => monoFamily(cfg.fontFamily);

  function layout() {
    const rect = parent.getBoundingClientRect();
    width = Math.max(1, Math.round(rect.width));
    height = Math.max(1, Math.round(rect.height));
    dpr = Math.min(window.devicePixelRatio || 1, cfg.maxDpr);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    const advance = measureAdvance(ctx!, family());
    const targetW = window.innerWidth < 768 ? cfg.cellWidthMobile : cfg.cellWidth;
    cols = Math.max(1, Math.floor(width / targetW));
    cellW = width / cols;
    const size = cellW / advance;
    rows = Math.max(1, Math.floor(height / size));
    cellH = height / rows; // stretch a hair so the grid fills the box exactly
    font = `${size.toFixed(2)}px ${family()}`;
    grid = sizeGrid(grid, cols, rows);
    core.resize(cols, rows, cellW, cellH);
  }

  function draw(now: number) {
    const animating = core.render(grid, now);
    const c = ctx!;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, width, height);
    drawGrid(c, grid, { cellW, cellH, font, gap: 2, quant: 3 });
    return animating;
  }

  function twinkling() {
    return cfg.twinkle > 0 && introPlayed && !reducedMotion.matches && onScreen && !document.hidden;
  }

  function loop(now: number) {
    raf = 0;
    if (disposed) return;
    const tw = twinkling();
    if (tw && now - lastTwinkle > 90) {
      lastTwinkle = now;
      core.sprinkle(now, cfg.twinkle);
    }
    // twinkle redraws at ~15 fps; intro and hover run at full rate
    const needDraw = !tw || now - lastDraw >= 66;
    let animating = true;
    if (needDraw) {
      lastDraw = now;
      animating = draw(now);
    }
    if (animating || tw) raf = requestAnimationFrame(loop);
  }

  function kick() {
    if (!raf && !disposed) raf = requestAnimationFrame(loop);
  }

  function startIntro() {
    introPlayed = true;
    core.startIntro(performance.now());
    kick();
  }

  function rebuild() {
    try {
      layout();
      if (reducedMotion.matches || !cfg.intro) {
        introPlayed = true;
        draw(performance.now());
        kick();
      } else if (introPlayed) {
        draw(performance.now());
      } else if (introPending) {
        startIntro();
      }
      // Otherwise stay blank until the section scrolls into view.
    } catch (err) {
      fail(err);
    }
  }

  function fail(err: unknown) {
    if (disposed) return;
    disposed = true;
    cleanup();
    options.onError?.(err);
  }

  const onMove = (e: PointerEvent) => {
    if (!cfg.hover || noHover.matches || reducedMotion.matches || !introPlayed) return;
    const rect = canvas.getBoundingClientRect();
    if (core.ripple(e.clientX - rect.left, e.clientY - rect.top, cfg.hoverRadius, performance.now())) kick();
  };

  const onResize = () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      if (!core.ready || disposed) return;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      rebuild();
    }, 120);
  };

  const ro = new ResizeObserver(onResize);
  const vis = new IntersectionObserver(
    (entries) => {
      onScreen = entries.some((e) => e.isIntersecting);
      if (onScreen) kick();
    },
    { threshold: 0 }
  );
  if (cfg.twinkle > 0) vis.observe(canvas);
  const onVisible = () => {
    if (!document.hidden) kick();
  };
  if (cfg.twinkle > 0) document.addEventListener("visibilitychange", onVisible);

  const io = new IntersectionObserver(
    (entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      introPending = true;
      io.disconnect();
      if (core.ready && !introPlayed) {
        if (reducedMotion.matches) {
          introPlayed = true;
          draw(performance.now());
        } else startIntro();
      }
    },
    { threshold: 0.2 }
  );

  function cleanup() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    window.clearTimeout(resizeTimer);
    ro.disconnect();
    io.disconnect();
    vis.disconnect();
    document.removeEventListener("visibilitychange", onVisible);
    canvas.removeEventListener("pointermove", onMove);
  }

  core
    .load()
    .then(() => {
      if (disposed) return;
      rebuild();
      ro.observe(parent);
      canvas.addEventListener("pointermove", onMove, { passive: true });
      if ("fonts" in document) {
        document.fonts.load(`12px ${family()}`).then(() => {
          if (disposed || !core.ready) return;
          rebuild();
        });
      }
    })
    .catch(fail);
  io.observe(canvas);

  return () => {
    disposed = true;
    cleanup();
  };
}
