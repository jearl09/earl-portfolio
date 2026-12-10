/**
 * The museum floor plan: a long gallery hall seen head-on. Everything is in
 * metres. x runs along the hall from the entrance (0) to the far end; y is
 * depth from the back wall (0) toward the viewer; z is up.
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
  /** Left edge along the hall and width. */
  x: number;
  w: number;
  /** For floor pieces: depth of the front face from the back wall and depth of the piece. */
  y: number;
  d: number;
  /** Floor pieces: height of the base. Wall pieces: vertical extent [z0, z1]. */
  z0: number;
  z1: number;
}

export interface MuseumMap {
  hall: { length: number; depth: number; wallH: number };
  /** Where the visitor may walk: depth band [yMin, yMax]. */
  band: { yMin: number; yMax: number };
  spawn: { x: number; y: number };
  exhibits: Exhibit[];
}

const copy = (id: Experiment["id"], blurb: string) => {
  const e = experimentById(id);
  return { id, index: e.index, title: e.title, sourceUrl: e.sourceUrl, blurb };
};

/** Height of the glass above a case's pedestal, metres. */
export const CASE_GLASS_H = 2.1;
/** How far the meadow's flowers rise above a planter's rim, metres. */
export const PLANTER_GROWTH = 1.5;

export const MUSEUM_MAP: MuseumMap = {
  hall: { length: 38, depth: 4.2, wallH: 3.2 },
  band: { yMin: 1.0, yMax: 3.7 },
  spawn: { x: 2.4, y: 2.8 },
  exhibits: [
    {
      ...copy("portrait", "Each cell averages the photo under it; a Sobel pass keeps the outlines."),
      kind: "wall",
      x: 5.4,
      w: 2.0,
      y: 0,
      d: 0,
      z0: 0.95,
      z1: 2.85,
    },
    {
      ...copy("hourglass", "Raymarched signed distance fields; the top bulb holds what is left of the hour."),
      kind: "case",
      x: 11.0,
      w: 1.8,
      y: 0.9,
      d: 1.2,
      z0: 0,
      z1: 0.8,
    },
    {
      ...copy("meadow", "Seven species rasterised into characters every frame, moving in the wind."),
      kind: "planter",
      x: 16.4,
      w: 4.8,
      y: 0.9,
      d: 1.2,
      z0: 0,
      z1: 0.62,
    },
    {
      ...copy("wings", "A photograph warped over a three-bone rig and redrawn as text."),
      kind: "wall",
      x: 24.2,
      w: 6.6,
      y: 0,
      d: 0,
      z0: 0.7,
      z1: 2.95,
    },
    {
      ...copy("blackhole", "Shadow, photon ring, Doppler-beamed disk, lensed far side."),
      kind: "door",
      x: 33.2,
      w: 2.6,
      y: 0,
      d: 0,
      z0: 0,
      z1: 2.7,
    },
  ],
};

/** Floor rectangle the visitor cannot enter, or null for wall pieces. */
export function footprint(e: Exhibit): { x0: number; y0: number; x1: number; y1: number } | null {
  if (e.kind === "case" || e.kind === "planter") return { x0: e.x - 0.05, y0: 0, x1: e.x + e.w + 0.05, y1: e.y + e.d };
  return null;
}

/** Where a visitor stands to look at a piece. */
export function viewpoint(e: Exhibit): { x: number; y: number } {
  if (e.kind === "case" || e.kind === "planter") return { x: e.x + e.w / 2, y: e.y + e.d + 0.8 };
  return { x: e.x + e.w / 2, y: 2.4 };
}
