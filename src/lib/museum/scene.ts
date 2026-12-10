/**
 * The static room, painted once as a lit, textured scene into a 2D canvas.
 * The engine converts it to text afterwards, so everything here is plain
 * fills and gradients in CSS px, projected through the engine's camera.
 */
import type { MuseumMap } from "./map";

export interface Projector {
  /** Screen px of a world point (metres). */
  px(x: number, y: number, z: number): number;
  py(x: number, y: number, z: number): number;
  /** Screen px per metre at depth y. */
  ppm(y: number): number;
}

type P3 = [number, number, number];

const hash = (i: number, j: number) => {
  let h = (i * 374761393 + j * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

/* ---- palette: cool slate room, warm amber light ---- */
const PLASTER = "#3a4466";
const PLASTER_DARK = "#2c3450";
const WAINSCOT = "#2a3150";
const WAINSCOT_PANEL = "#303a5c";
const BASEBOARD = "#1a1f33";
const RAIL = "#4a557a";
const CEILING = "#1c2238";
const BEAM = "#3a3050";
const BEAM_SIDE = "#1e1a2c";
const PLANK = [86, 72, 60];
const STONE = "#4b526c";
const STONE_LIGHT = "#5e6684";
const MORTAR = "#2a2f45";
const SOIL = "#2e2219";
const BRASS = "#b08a48";
const BRASS_LIGHT = "#e2c37a";
const ROPE = "#7a2232";
const WOOD = "#5a4634";
const WOOD_LIGHT = "#76604a";
const AMBER = "255,178,96";
const ORANGE = "255,122,26";

export function paintScene(c: CanvasRenderingContext2D, P: Projector, map: MuseumMap, W: number, H: number) {
  const { w: RW, depth: D, h: RH } = map.room;

  const poly = (pts: P3[], fill: string | CanvasGradient) => {
    c.beginPath();
    pts.forEach((p, i) => (i ? c.lineTo(P.px(...p), P.py(...p)) : c.moveTo(P.px(...p), P.py(...p))));
    c.closePath();
    c.fillStyle = fill;
    c.fill();
  };
  const strokeLine = (a: P3, b: P3, style: string, width: number) => {
    c.beginPath();
    c.moveTo(P.px(...a), P.py(...a));
    c.lineTo(P.px(...b), P.py(...b));
    c.strokeStyle = style;
    c.lineWidth = width;
    c.stroke();
  };
  /** Ellipse on the floor plane at (x, y) with radii in metres, foreshortened. */
  const floorEllipse = (x: number, y: number, rx: number, ry: number, inner: string, outer: string) => {
    const cx = P.px(x, y, 0), cy = P.py(x, y, 0);
    const k = P.ppm(y);
    const sry = Math.abs(P.py(x, y - ry, 0) - P.py(x, y + ry, 0)) / 2;
    c.save();
    c.translate(cx, cy);
    c.scale(1, Math.max(0.05, sry / (rx * k)));
    const g = c.createRadialGradient(0, 0, 0, 0, 0, rx * k);
    g.addColorStop(0, inner);
    g.addColorStop(1, outer);
    c.fillStyle = g;
    c.beginPath();
    c.arc(0, 0, rx * k, 0, Math.PI * 2);
    c.fill();
    c.restore();
  };
  /** Radial glow on a wall (x–z plane at y=0, or y–z plane at x=0 / x=RW). */
  const glow = (cx: number, cy: number, r: number, inner: string, outer: string) => {
    const g = c.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, inner);
    g.addColorStop(1, outer);
    c.fillStyle = g;
    c.beginPath();
    c.arc(cx, cy, r, 0, Math.PI * 2);
    c.fill();
  };

  c.fillStyle = "#0c0c0c";
  c.fillRect(0, 0, W, H);

  /* ---- ceiling with beams ---- */
  poly([[0, 0, RH], [RW, 0, RH], [RW, D, RH], [0, D, RH]], CEILING);
  const beamN = 6, beamW = 0.32, beamD = 0.3;
  for (let i = 0; i < beamN; i++) {
    const x0 = 1.4 + i * ((RW - 2.8) / (beamN - 1)) - beamW / 2, x1 = x0 + beamW;
    poly([[x0, 0, RH - beamD], [x1, 0, RH - beamD], [x1, D, RH - beamD], [x0, D, RH - beamD]], BEAM);
    // the side face toward the room centre
    if (x0 + beamW / 2 < RW / 2) poly([[x1, 0, RH], [x1, 0, RH - beamD], [x1, D, RH - beamD], [x1, D, RH]], BEAM_SIDE);
    else poly([[x0, 0, RH], [x0, 0, RH - beamD], [x0, D, RH - beamD], [x0, D, RH]], BEAM_SIDE);
  }
  // cross beam along the back wall top
  poly([[0, 0, RH - beamD], [RW, 0, RH - beamD], [RW, beamW, RH - beamD], [0, beamW, RH - beamD]], BEAM);
  poly([[0, beamW, RH], [RW, beamW, RH], [RW, beamW, RH - beamD], [0, beamW, RH - beamD]], BEAM_SIDE);

  /* ---- walls: plaster above, wainscot below, baseboard ---- */
  const RAIL_Z = 1.7, BASE_Z = 0.16;
  const wallGrad = (x0: number, z0: number, x1: number, z1: number) => {
    const g = c.createLinearGradient(x0, z0, x1, z1);
    g.addColorStop(0, PLASTER);
    g.addColorStop(1, PLASTER_DARK);
    return g;
  };
  // back wall
  poly([[0, 0, RAIL_Z], [RW, 0, RAIL_Z], [RW, 0, RH], [0, 0, RH]], wallGrad(0, P.py(0, 0, RAIL_Z), 0, P.py(0, 0, RH)));
  poly([[0, 0, 0], [RW, 0, 0], [RW, 0, RAIL_Z], [0, 0, RAIL_Z]], WAINSCOT);
  // side walls
  for (const side of [0, RW]) {
    const g = c.createLinearGradient(P.px(side, 0, 2), 0, P.px(side, D, 2), 0);
    g.addColorStop(0, PLASTER_DARK);
    g.addColorStop(1, "#232a42");
    poly([[side, 0, RAIL_Z], [side, D, RAIL_Z], [side, D, RH], [side, 0, RH]], g);
    poly([[side, 0, 0], [side, D, 0], [side, D, RAIL_Z], [side, 0, RAIL_Z]], WAINSCOT);
  }
  // plaster grain: short translucent strokes
  c.save();
  c.beginPath();
  const bw0 = P.px(0, 0, 0), bw1 = P.px(RW, 0, 0), bz0 = P.py(0, 0, RAIL_Z), bz1 = P.py(0, 0, RH);
  c.rect(bw0, bz1, bw1 - bw0, bz0 - bz1);
  c.clip();
  for (let i = 0; i < 2600; i++) {
    const x = bw0 + hash(i, 1) * (bw1 - bw0), y = bz1 + hash(i, 2) * (bz0 - bz1);
    const l = hash(i, 3) > 0.5;
    c.fillStyle = l ? "rgba(255,255,255,0.045)" : "rgba(0,0,0,0.09)";
    c.fillRect(x, y, 1 + hash(i, 4) * 4, 1);
  }
  c.restore();
  // wainscot panels (back wall, then side walls)
  const panelW = 1.25, inset = 0.14;
  for (let x = 0.3; x + panelW < RW - 0.2; x += panelW + 0.1) {
    poly([[x + inset, 0, BASE_Z + inset], [x + panelW - inset, 0, BASE_Z + inset], [x + panelW - inset, 0, RAIL_Z - inset], [x + inset, 0, RAIL_Z - inset]], WAINSCOT_PANEL);
    strokeLine([x + inset, 0, RAIL_Z - inset], [x + panelW - inset, 0, RAIL_Z - inset], "rgba(255,255,255,0.14)", 1);
    strokeLine([x + inset, 0, BASE_Z + inset], [x + inset, 0, RAIL_Z - inset], "rgba(255,255,255,0.1)", 1);
    strokeLine([x + inset, 0, BASE_Z + inset], [x + panelW - inset, 0, BASE_Z + inset], "rgba(0,0,0,0.35)", 1);
    strokeLine([x + panelW - inset, 0, BASE_Z + inset], [x + panelW - inset, 0, RAIL_Z - inset], "rgba(0,0,0,0.3)", 1);
  }
  for (const side of [0, RW]) {
    for (let y = 0.4; y + 1.4 < D; y += 1.5) {
      poly([[side, y + inset, BASE_Z + inset], [side, y + 1.4 - inset, BASE_Z + inset], [side, y + 1.4 - inset, RAIL_Z - inset], [side, y + inset, RAIL_Z - inset]], WAINSCOT_PANEL);
      strokeLine([side, y + inset, RAIL_Z - inset], [side, y + 1.4 - inset, RAIL_Z - inset], "rgba(255,255,255,0.12)", 1);
    }
    strokeLine([side, 0, RAIL_Z], [side, D, RAIL_Z], RAIL, 2);
    poly([[side, 0, 0], [side, D, 0], [side, D, BASE_Z], [side, 0, BASE_Z]], BASEBOARD);
  }
  strokeLine([0, 0, RAIL_Z], [RW, 0, RAIL_Z], RAIL, 2);
  poly([[0, 0, 0], [RW, 0, 0], [RW, 0, BASE_Z], [0, 0, BASE_Z]], BASEBOARD);

  /* ---- side wall decoration: a banner on the left, a notice on the right ---- */
  poly([[0, 3.2, 1.9], [0, 4.6, 1.9], [0, 4.6, 4.2], [0, 3.2, 4.2]], "#4d1c2a");
  poly([[0, 3.3, 2.0], [0, 4.5, 2.0], [0, 4.5, 4.1], [0, 3.3, 4.1]], "#5c2232");
  strokeLine([0, 3.9, 2.1], [0, 3.9, 4.0], "rgba(226,195,122,0.5)", 2);
  poly([[RW, 3.4, 2.1], [RW, 4.8, 2.1], [RW, 4.8, 3.3], [RW, 3.4, 3.3]], "#262c45");
  strokeLine([RW, 3.4, 2.1], [RW, 4.8, 2.1], BRASS, 2);
  strokeLine([RW, 3.4, 3.3], [RW, 4.8, 3.3], BRASS, 2);

  /* ---- floor: planks running toward the back wall ---- */
  const plankW = 0.36;
  let pi = 0;
  for (let x = 0; x < RW; x += plankW, pi++) {
    const x1 = Math.min(RW, x + plankW);
    const k = 0.82 + hash(pi, 9) * 0.3;
    const col = `rgb(${Math.round(PLANK[0] * k)},${Math.round(PLANK[1] * k)},${Math.round(PLANK[2] * k)})`;
    poly([[x, 0, 0], [x1, 0, 0], [x1, D, 0], [x, D, 0]], col);
    // grain
    for (let g = 0; g < 2; g++) {
      const gx = x + 0.06 + hash(pi, 20 + g) * (plankW - 0.12);
      strokeLine([gx, 0, 0], [gx, D, 0], "rgba(0,0,0,0.22)", 1);
    }
    // board ends
    let y = hash(pi, 30) * 2.5;
    while (y < D) {
      strokeLine([x, y, 0], [x1, y, 0], "rgba(0,0,0,0.5)", 1);
      y += 2.2 + hash(pi, 40 + Math.round(y * 7)) * 1.6;
    }
    strokeLine([x, 0, 0], [x, D, 0], "rgba(0,0,0,0.45)", 1);
  }
  // cool fall-off toward the front, a little indigo in the shade
  const fg = c.createLinearGradient(0, P.py(RW / 2, 0, 0), 0, P.py(RW / 2, D, 0));
  fg.addColorStop(0, "rgba(40,48,80,0.25)");
  fg.addColorStop(1, "rgba(20,24,40,0.55)");
  poly([[0, 0, 0], [RW, 0, 0], [RW, D, 0], [0, D, 0]], fg);

  /* ---- light: spot cones on the back wall, pools on the floor, sconces ---- */
  const cone = (x: number, w: number, tint: string, zTop = RH - beamD, zBot = 0) => {
    const g = c.createLinearGradient(0, P.py(x, 0, zTop), 0, P.py(x, 0, zBot));
    g.addColorStop(0, tint.replace("A", "0.5"));
    g.addColorStop(1, tint.replace("A", "0"));
    poly([[x - 0.25, 0, zTop], [x + 0.25, 0, zTop], [x + w / 2 + 1.0, 0, zBot], [x - w / 2 - 1.0, 0, zBot]], g);
  };
  for (const e of map.exhibits) {
    const cx = e.x + e.w / 2;
    if (e.kind === "door") {
      cone(cx, e.w, `rgba(${ORANGE},A)`);
      floorEllipse(cx, 1.9, 2.8, 2.2, `rgba(${ORANGE},0.5)`, `rgba(${ORANGE},0)`);
    } else if (e.kind === "wall") {
      cone(cx, e.w, `rgba(${AMBER},A)`);
      floorEllipse(cx, 1.6, e.w / 2 + 1.2, 1.4, `rgba(${AMBER},0.4)`, `rgba(${AMBER},0)`);
    } else {
      floorEllipse(cx, e.y + e.d / 2, e.w / 2 + 1.6, 1.8, `rgba(${AMBER},0.32)`, `rgba(${AMBER},0)`);
    }
  }
  const sconce = (x: number, y: number, z: number, onSide: number | null) => {
    const cx = P.px(x, y, z), cy = P.py(x, y, z);
    const k = P.ppm(y);
    glow(cx, cy, 1.5 * k, `rgba(${AMBER},0.55)`, `rgba(${AMBER},0)`);
    // bracket and lamp
    if (onSide === null) {
      poly([[x - 0.12, 0, z - 0.3], [x + 0.12, 0, z - 0.3], [x + 0.06, 0, z - 0.05], [x - 0.06, 0, z - 0.05]], "#1c1a24");
    } else {
      poly([[onSide, y - 0.12, z - 0.3], [onSide, y + 0.12, z - 0.3], [onSide, y + 0.06, z - 0.05], [onSide, y - 0.06, z - 0.05]], "#1c1a24");
    }
    glow(cx, cy, 0.16 * k, "#fff0cc", `rgba(${AMBER},0.2)`);
  };
  for (const x of map.sconces.back) sconce(x, 0, map.sconces.z, null);
  for (const y of map.sconces.side) {
    sconce(0, y, map.sconces.z, 0);
    sconce(RW, y, map.sconces.z, RW);
  }

  /* ---- wall furniture: door frame, portrait backing, wings bracket, plaques ---- */
  const plaque = (x: number, y: number, z: number, w: number) => {
    poly([[x - w / 2, y, z - 0.11], [x + w / 2, y, z - 0.11], [x + w / 2, y, z + 0.11], [x - w / 2, y, z + 0.11]], BRASS);
    strokeLine([x - w / 2, y, z + 0.11], [x + w / 2, y, z + 0.11], BRASS_LIGHT, 1);
  };
  const stoneBlocks = (pts: (ix: number, iz: number) => P3, nx: number, nz: number) => {
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const k = 0.9 + hash(i, j + 50) * 0.25;
        poly([pts(i, j), pts(i + 1, j), pts(i + 1, j + 1), pts(i, j + 1)], j % 2 === i % 2 ? STONE : `rgba(94,102,132,${k})`);
      }
    }
  };
  for (const e of map.exhibits) {
    const cx = e.x + e.w / 2;
    if (e.kind === "door") {
      const J = 0.32, L = 0.36;
      // jambs and lintel in stone blocks, the opening black
      poly([[e.x, 0, 0], [e.x + e.w, 0, 0], [e.x + e.w, 0, e.z1], [e.x, 0, e.z1]], "#000000");
      stoneBlocks((i, j) => [e.x - J + i * J, 0.01, j * (e.z1 / 6)], 1, 6);
      stoneBlocks((i, j) => [e.x + e.w + i * J, 0.01, j * (e.z1 / 6)], 1, 6);
      stoneBlocks((i, j) => [e.x - J + i * ((e.w + 2 * J) / 4), 0.01, e.z1 + j * L], 4, 1);
      for (let j = 1; j < 6; j++) {
        strokeLine([e.x - J, 0.01, j * (e.z1 / 6)], [e.x, 0.01, j * (e.z1 / 6)], MORTAR, 1.5);
        strokeLine([e.x + e.w, 0.01, j * (e.z1 / 6)], [e.x + e.w + J, 0.01, j * (e.z1 / 6)], MORTAR, 1.5);
      }
      // threshold slab
      poly([[e.x - 0.25, 0, 0.001], [e.x + e.w + 0.25, 0, 0.001], [e.x + e.w + 0.25, 0.55, 0.001], [e.x - 0.25, 0.55, 0.001]], STONE_LIGHT);
      strokeLine([e.x - 0.25, 0.55, 0.002], [e.x + e.w + 0.25, 0.55, 0.002], MORTAR, 2);
      plaque(cx, 0.015, e.z1 + L + 0.3, 1.1);
    } else if (e.id === "portrait") {
      poly([[e.x - 0.12, 0, e.z0 - 0.12], [e.x + e.w + 0.12, 0, e.z0 - 0.12], [e.x + e.w + 0.12, 0, e.z1 + 0.12], [e.x - 0.12, 0, e.z1 + 0.12]], "#15182a");
      plaque(cx, 0.015, e.z0 - 0.4, 1.0);
    } else if (e.id === "wings") {
      // a dark backing the width of the span, a mounting plate and the arm
      poly([[e.x - 0.1, 0, e.z0 - 0.1], [e.x + e.w + 0.1, 0, e.z0 - 0.1], [e.x + e.w + 0.1, 0, e.z1 + 0.1], [e.x - 0.1, 0, e.z1 + 0.1]], "#0f1220");
      const g = c.createLinearGradient(P.px(cx - 0.13, 0, 0), 0, P.px(cx + 0.13, 0, 0), 0);
      g.addColorStop(0, "#5c6070");
      g.addColorStop(0.5, "#9aa0b4");
      g.addColorStop(1, "#484c5c");
      poly([[cx - 0.13, 0, e.z0 - 0.1], [cx + 0.13, 0, e.z0 - 0.1], [cx + 0.13, 0, e.z1 + 0.1], [cx - 0.13, 0, e.z1 + 0.1]], g);
      const zm = (e.z0 + e.z1) / 2;
      poly([[cx - 0.9, 0, zm - 0.04], [cx + 0.9, 0, zm - 0.04], [cx + 0.9, 0, zm + 0.04], [cx - 0.9, 0, zm + 0.04]], "#6a6e80");
      plaque(cx, 0.015, e.z0 - 0.4, 1.0);
    }
  }

  /* ---- things on the floor, far to near ---- */
  const shadow = (x: number, y: number, rx: number, ry: number, a = 0.6) => floorEllipse(x, y, rx, ry, `rgba(0,0,0,${a})`, "rgba(0,0,0,0)");
  const box = (x0: number, y0: number, x1: number, y1: number, h: number, front: string, top: string, side: string, z0 = 0) => {
    poly([[x0, y0, z0 + h], [x1, y0, z0 + h], [x1, y1, z0 + h], [x0, y1, z0 + h]], top);
    const mid = (x0 + x1) / 2;
    if (mid < RW / 2) poly([[x1, y0, z0], [x1, y1, z0], [x1, y1, z0 + h], [x1, y0, z0 + h]], side);
    else poly([[x0, y0, z0], [x0, y1, z0], [x0, y1, z0 + h], [x0, y0, z0 + h]], side);
    poly([[x0, y1, z0], [x1, y1, z0], [x1, y1, z0 + h], [x0, y1, z0 + h]], front);
  };
  const post = (x: number, y: number) => {
    const k = P.ppm(y);
    shadow(x, y, 0.3, 0.2, 0.5);
    const g = c.createLinearGradient(P.px(x - 0.04, y, 0), 0, P.px(x + 0.04, y, 0), 0);
    g.addColorStop(0, "#6a5024");
    g.addColorStop(0.4, BRASS_LIGHT);
    g.addColorStop(1, "#5a4420");
    poly([[x - 0.04, y, 0], [x + 0.04, y, 0], [x + 0.04, y, 0.95], [x - 0.04, y, 0.95]], g);
    poly([[x - 0.12, y, 0], [x + 0.12, y, 0], [x + 0.12, y, 0.06], [x - 0.12, y, 0.06]], BRASS);
    const cx = P.px(x, y, 1.02), cy = P.py(x, y, 1.02);
    glow(cx, cy, 0.5 * k, `rgba(${AMBER},0.45)`, `rgba(${AMBER},0)`);
    glow(cx, cy, 0.085 * k, "#fff4d8", BRASS_LIGHT);
  };
  const rope = (a: { x: number; y: number }, b: { x: number; y: number }) => {
    const x0 = P.px(a.x, a.y, 0.9), y0 = P.py(a.x, a.y, 0.9), x1 = P.px(b.x, b.y, 0.9), y1 = P.py(b.x, b.y, 0.9);
    const mx = (x0 + x1) / 2, my = (y0 + y1) / 2 + 0.28 * P.ppm((a.y + b.y) / 2);
    c.beginPath();
    c.moveTo(x0, y0);
    c.quadraticCurveTo(mx, my + 0.28 * P.ppm(a.y), x1, y1);
    c.strokeStyle = ROPE;
    c.lineWidth = Math.max(2, 0.06 * P.ppm(a.y));
    c.stroke();
  };
  for (const pair of map.posts) {
    rope(pair[0], pair[1]);
    for (const p of pair) post(p.x, p.y);
  }

  // bench: seat on two solid ends
  const b = map.bench;
  shadow(b.x, b.y + b.d / 2, b.w / 2 + 0.3, 0.6, 0.55);
  box(b.x - b.w / 2 + 0.1, b.y + 0.05, b.x - b.w / 2 + 0.3, b.y + b.d - 0.05, b.h - 0.08, "#3a2c20", WOOD, "#2e241a");
  box(b.x + b.w / 2 - 0.3, b.y + 0.05, b.x + b.w / 2 - 0.1, b.y + b.d - 0.05, b.h - 0.08, "#3a2c20", WOOD, "#2e241a");
  box(b.x - b.w / 2, b.y, b.x + b.w / 2, b.y + b.d, 0.08, WOOD, WOOD_LIGHT, "#3e3022", b.h - 0.08);

  for (const e of map.exhibits) {
    if (e.kind === "case") {
      shadow(e.x + e.w / 2, e.y + e.d / 2, e.w / 2 + 0.5, e.d / 2 + 0.4);
      box(e.x, e.y, e.x + e.w, e.y + e.d, e.z1, "#3c4259", "#5a6280", "#333a52");
      // glass tint on the front and top
      const gt = 1.9;
      poly([[e.x, e.y + e.d, e.z1], [e.x + e.w, e.y + e.d, e.z1], [e.x + e.w, e.y + e.d, e.z1 + gt], [e.x, e.y + e.d, e.z1 + gt]], "rgba(160,190,230,0.06)");
      poly([[e.x, e.y, e.z1 + gt], [e.x + e.w, e.y, e.z1 + gt], [e.x + e.w, e.y + e.d, e.z1 + gt], [e.x, e.y + e.d, e.z1 + gt]], "rgba(160,190,230,0.1)");
      plaque(e.x + e.w / 2, e.y + e.d + 0.001, e.z1 * 0.55, 0.9);
    } else if (e.kind === "planter") {
      shadow(e.x + e.w / 2, e.y + e.d / 2, e.w / 2 + 0.6, e.d / 2 + 0.5);
      // stone border: blocks on the front face and a lighter rim on top
      const nb = Math.round(e.w / 0.55);
      stoneBlocks((i, j) => [e.x + (i * e.w) / nb, e.y + e.d + 0.001, j * (e.z1 / 2)], nb, 2);
      for (let i = 1; i < nb; i++) strokeLine([e.x + (i * e.w) / nb, e.y + e.d + 0.002, 0], [e.x + (i * e.w) / nb, e.y + e.d + 0.002, e.z1], MORTAR, 1.5);
      strokeLine([e.x, e.y + e.d + 0.002, e.z1 / 2], [e.x + e.w, e.y + e.d + 0.002, e.z1 / 2], MORTAR, 1.5);
      // side face
      if (e.x + e.w / 2 < RW / 2) poly([[e.x + e.w, e.y, 0], [e.x + e.w, e.y + e.d, 0], [e.x + e.w, e.y + e.d, e.z1], [e.x + e.w, e.y, e.z1]], STONE);
      else poly([[e.x, e.y, 0], [e.x, e.y + e.d, 0], [e.x, e.y + e.d, e.z1], [e.x, e.y, e.z1]], STONE);
      // rim and soil
      poly([[e.x, e.y, e.z1], [e.x + e.w, e.y, e.z1], [e.x + e.w, e.y + e.d, e.z1], [e.x, e.y + e.d, e.z1]], STONE_LIGHT);
      poly([[e.x + 0.18, e.y + 0.18, e.z1 + 0.001], [e.x + e.w - 0.18, e.y + 0.18, e.z1 + 0.001], [e.x + e.w - 0.18, e.y + e.d - 0.18, e.z1 + 0.001], [e.x + 0.18, e.y + e.d - 0.18, e.z1 + 0.001]], SOIL);
      for (let i = 0; i < 160; i++) {
        const sx = e.x + 0.2 + hash(i, 70) * (e.w - 0.4), sy = e.y + 0.2 + hash(i, 71) * (e.d - 0.4);
        c.fillStyle = hash(i, 72) > 0.5 ? "rgba(255,220,160,0.12)" : "rgba(0,0,0,0.3)";
        c.fillRect(P.px(sx, sy, e.z1), P.py(sx, sy, e.z1), 2, 1);
      }
      plaque(e.x + e.w / 2, e.y + e.d + 0.003, e.z1 * 0.5, 0.9);
    }
  }
}
