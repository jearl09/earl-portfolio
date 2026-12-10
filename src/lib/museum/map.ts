/* ==========================================================================
   museum/map.ts — the floor plan. World units are metres; x runs left →
   right, y runs from the back wall (0) toward the entrance (room.h), z is up.
   Everything the engine needs about the layout lives here: walls come from
   the room box, exhibits are rectangles with a kind and, for wall pieces,
   the wall they hang on.
   ========================================================================== */

export type ExhibitKind = "case" | "planter" | "wall" | "door";
export type WallSide = "north" | "west" | "east";

export interface Exhibit {
  id: Experiment["id"];
  /** Number and title as they appear on the Play page. */
  index: string;
  title: string;
  /** One line from the piece's notes, read out on the plaque. */
  blurb: string;
  sourceUrl: string;
  kind: ExhibitKind;
  /** Footprint on the floor (metres). Wall pieces use x/y for their position along the wall. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Height of the base or case; for wall pieces the vertical extent [bottom, top]. */
  z: number;
  z0?: number;
  wall?: WallSide;
}

/** Height of the glass above a case's pedestal, metres. */
export const CASE_GLASS_H = 2.3;
/** How far the meadow's flowers rise above a planter's rim, metres. */
export const PLANTER_GROWTH = 1.4;

export interface MuseumMap {
  room: { w: number; h: number; wallH: number };
  spawn: { x: number; y: number };
  exhibits: Exhibit[];
}

import { experimentById, type Experiment } from "@/data/experiments";

const copy = (id: Experiment["id"], blurb: string) => {
  const e = experimentById(id);
  return { id, index: e.index, title: e.title, sourceUrl: e.sourceUrl, blurb };
};

export const MUSEUM_MAP: MuseumMap = {
  room: { w: 22, h: 18, wallH: 3.6 },
  spawn: { x: 11, y: 16.2 },
  exhibits: [
    {
      ...copy("blackhole", "Shadow, photon ring, Doppler-beamed disk, lensed far side."),
      kind: "door",
      wall: "north",
      x: 9.2,
      y: 0,
      w: 3.6,
      h: 0.3,
      z: 3.0,
      z0: 0,
    },
    {
      ...copy("hourglass", "Raymarched signed distance fields; the top bulb holds what is left of the hour."),
      kind: "case",
      x: 5.4,
      y: 7.0,
      w: 2.6,
      h: 2.6,
      z: 1.0,
    },
    {
      ...copy("meadow", "Seven species rasterised into characters every frame, moving in the wind."),
      kind: "planter",
      x: 11.6,
      y: 7.2,
      w: 4.8,
      h: 2.4,
      z: 0.7,
    },
    {
      ...copy("wings", "A photograph warped over a three-bone rig and redrawn as text."),
      kind: "wall",
      wall: "east",
      x: 22,
      y: 4.2,
      w: 6.6,
      h: 0.25,
      z: 3.3,
      z0: 0.8,
    },
    {
      ...copy("portrait", "Each cell averages the photo under it; a Sobel pass keeps the outlines."),
      kind: "wall",
      wall: "west",
      x: 0,
      y: 5.2,
      w: 3.2,
      h: 0.25,
      z: 3.3,
      z0: 0.7,
    },
  ],
};

/** Axis-aligned floor footprint of an exhibit, or null for wall pieces (they have no footprint). */
export function footprint(e: Exhibit): { x0: number; y0: number; x1: number; y1: number } | null {
  if (e.kind === "door") return null;
  if (e.kind === "wall") {
    // side pieces hang on a partition that juts out from the wall (see museum.ts panelEnds)
    if (e.wall === "west") return { x0: 0, y0: e.y - 0.5, x1: e.w + 0.7, y1: e.y + 0.1 };
    if (e.wall === "east") return { x0: e.x - e.w - 0.7, y0: e.y - 0.5, x1: e.x, y1: e.y + 0.1 };
    return null;
  }
  return { x0: e.x, y0: e.y, x1: e.x + e.w, y1: e.y + e.h };
}

/** Where the visitor stands to look at a piece: in front of the footprint or against the wall. */
export function viewpoint(e: Exhibit): { x: number; y: number } {
  if (e.kind === "door") return { x: e.x + e.w / 2, y: 1.6 };
  if (e.kind === "wall") {
    if (e.wall === "west") return { x: 0.3 + e.w / 2, y: e.y + 1.8 };
    if (e.wall === "east") return { x: e.x - 0.3 - e.w / 2, y: e.y + 1.8 };
    return { x: e.x + e.w / 2, y: 1.6 };
  }
  return { x: e.x + e.w / 2, y: e.y + e.h + 1.2 };
}
