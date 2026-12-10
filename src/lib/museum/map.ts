/**
 * The museum floor plan: one room seen in one-point perspective. Metres.
 * x runs left to right, y is depth from the back wall (0) to the front
 * opening (room.depth), z is up.
 */
import { experimentById, type Experiment } from "@/data/experiments";

export type ExhibitKind = "case" | "planter" | "wall" | "door";

export interface Exhibit {
  id: Experiment["id"];
  index: string;
  title: string;
  blurb: string;
  sourceUrl: string;
  kind: ExhibitKind;
  /** Left edge and width along x. */
  x: number;
  w: number;
  /** Floor pieces: depth of the back face from the back wall and depth of the piece. */
  y: number;
  d: number;
  /** Floor pieces: height of the base. Wall pieces: vertical extent [z0, z1]. */
  z0: number;
  z1: number;
}

export interface Post {
  x: number;
  y: number;
}

export interface MuseumMap {
  room: { w: number; depth: number; h: number };
  /** Where the visitor may walk. */
  band: { yMin: number; yMax: number; xMin: number; xMax: number };
  spawn: { x: number; y: number };
  exhibits: Exhibit[];
  /** Bench footprint: centre x, back depth, width, depth, seat height. */
  bench: { x: number; y: number; w: number; d: number; h: number };
  /** Velvet-rope posts; consecutive pairs are joined by a rope. */
  posts: Post[][];
  /** Warm sconces on the back wall (x) and on the side walls (y). */
  sconces: { back: number[]; side: number[]; z: number };
}

const copy = (id: Experiment["id"], blurb: string) => {
  const e = experimentById(id);
  return { id, index: e.index, title: e.title, sourceUrl: e.sourceUrl, blurb };
};

/** Height of the glass above a case's pedestal, metres. */
export const CASE_GLASS_H = 1.9;
/** How far the meadow's flowers rise above a bed's rim, metres. */
export const PLANTER_GROWTH = 1.45;

export const MUSEUM_MAP: MuseumMap = {
  room: { w: 18, depth: 11, h: 5 },
  band: { yMin: 1.1, yMax: 9.6, xMin: 0.5, xMax: 17.5 },
  spawn: { x: 9, y: 8.8 },
  bench: { x: 9, y: 5.4, w: 2.4, d: 0.55, h: 0.46 },
  posts: [
    [
      { x: 1.6, y: 1.5 },
      { x: 5.2, y: 1.5 },
    ],
    [
      { x: 11.4, y: 1.5 },
      { x: 17.4, y: 1.5 },
    ],
  ],
  sconces: { back: [1.0, 6.2, 11.2], side: [4.2, 8.2], z: 2.7 },
  exhibits: [
    {
      ...copy("portrait", "Each cell averages the photo under it; a Sobel pass keeps the outlines."),
      kind: "wall",
      x: 2.3,
      w: 2.3,
      y: 0,
      d: 0,
      z0: 1.45,
      z1: 3.45,
    },
    {
      ...copy("blackhole", "Shadow, photon ring, Doppler-beamed disk, lensed far side."),
      kind: "door",
      x: 7.7,
      w: 2.6,
      y: 0,
      d: 0,
      z0: 0,
      z1: 3.1,
    },
    {
      ...copy("wings", "A photograph warped over a three-bone rig and redrawn as text."),
      kind: "wall",
      x: 11.9,
      w: 5.7,
      y: 0,
      d: 0,
      z0: 1.5,
      z1: 3.6,
    },
    {
      ...copy("hourglass", "Raymarched signed distance fields; the top bulb holds what is left of the hour."),
      kind: "case",
      x: 3.4,
      w: 1.6,
      y: 7.4,
      d: 1.2,
      z0: 0,
      z1: 0.78,
    },
    {
      ...copy("meadow", "Seven species rasterised into characters every frame, moving in the wind."),
      kind: "planter",
      x: 11.6,
      w: 4.4,
      y: 7.2,
      d: 1.5,
      z0: 0,
      z1: 0.55,
    },
  ],
};

export interface Footprint {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Floor rectangles the visitor cannot enter. */
export function footprints(map: MuseumMap): Footprint[] {
  const out: Footprint[] = [];
  for (const e of map.exhibits) {
    if (e.kind === "case" || e.kind === "planter") out.push({ x0: e.x - 0.05, y0: e.y - 0.05, x1: e.x + e.w + 0.05, y1: e.y + e.d + 0.05 });
  }
  const b = map.bench;
  out.push({ x0: b.x - b.w / 2, y0: b.y, x1: b.x + b.w / 2, y1: b.y + b.d });
  for (const pair of map.posts) for (const p of pair) out.push({ x0: p.x - 0.12, y0: p.y - 0.12, x1: p.x + 0.12, y1: p.y + 0.12 });
  return out;
}

/** Where a visitor stands to look at a piece. */
export function viewpoint(e: Exhibit): { x: number; y: number } {
  if (e.kind === "case" || e.kind === "planter") return { x: e.x + e.w / 2, y: e.y + e.d + 0.9 };
  return { x: e.x + e.w / 2, y: 2.4 };
}
