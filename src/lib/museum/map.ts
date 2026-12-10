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
  id: string;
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

export interface MuseumMap {
  room: { w: number; h: number; wallH: number };
  spawn: { x: number; y: number };
  exhibits: Exhibit[];
}

const GH = "https://github.com/jearl09/earl-portfolio/blob/main/src/lib";

export const MUSEUM_MAP: MuseumMap = {
  room: { w: 22, h: 18, wallH: 3.6 },
  spawn: { x: 11, y: 16.2 },
  exhibits: [
    {
      id: "blackhole",
      index: "01",
      title: "Gargantua, in text",
      blurb: "Shadow, photon ring, Doppler-beamed disk, lensed far side.",
      sourceUrl: `${GH}/blackhole.ts`,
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
      id: "hourglass",
      index: "02",
      title: "Hourglass",
      blurb: "Raymarched signed distance fields; the top bulb holds what is left of the hour.",
      sourceUrl: `${GH}/hourglass.ts`,
      kind: "case",
      x: 6.2,
      y: 7.2,
      w: 1.8,
      h: 1.8,
      z: 1.1,
    },
    {
      id: "meadow",
      index: "03",
      title: "Meadow",
      blurb: "Seven species rasterised into characters every frame, moving in the wind.",
      sourceUrl: `${GH}/meadow.ts`,
      kind: "planter",
      x: 12.0,
      y: 7.4,
      w: 4.2,
      h: 2.2,
      z: 0.7,
    },
    {
      id: "wings",
      index: "04",
      title: "Wings",
      blurb: "A photograph warped over a three-bone rig and redrawn as text.",
      sourceUrl: `${GH}/wings.ts`,
      kind: "wall",
      wall: "east",
      x: 22,
      y: 4.6,
      w: 6.0,
      h: 0.25,
      z: 3.1,
      z0: 0.9,
    },
    {
      id: "portrait",
      index: "05",
      title: "Portrait",
      blurb: "Each cell averages the photo under it; a Sobel pass keeps the outlines.",
      sourceUrl: `${GH}/asciiImage.ts`,
      kind: "wall",
      wall: "west",
      x: 0,
      y: 5.4,
      w: 2.6,
      h: 0.25,
      z: 3.0,
      z0: 0.8,
    },
  ],
};

/** Axis-aligned floor footprint of an exhibit, or null for wall pieces (they have no footprint). */
export function footprint(e: Exhibit): { x0: number; y0: number; x1: number; y1: number } | null {
  if (e.kind === "door") return null;
  if (e.kind === "wall") {
    // side panels hang canted 30° into the room (see museum.ts panelEnds); block the swept strip
    const a = (30 * Math.PI) / 180;
    if (e.wall === "west") return { x0: 0, y0: e.y, x1: e.w * Math.sin(a) + 0.1, y1: e.y + e.w * Math.cos(a) };
    if (e.wall === "east") return { x0: WALL_X(e) - e.w * Math.sin(a) - 0.1, y0: e.y, x1: WALL_X(e), y1: e.y + e.w * Math.cos(a) };
    return null;
  }
  return { x0: e.x, y0: e.y, x1: e.x + e.w, y1: e.y + e.h };
}

const WALL_X = (e: Exhibit) => e.x;

/** Where the visitor stands to look at a piece: in front of the footprint or against the wall. */
export function viewpoint(e: Exhibit): { x: number; y: number } {
  if (e.kind === "door") return { x: e.x + e.w / 2, y: 1.6 };
  if (e.kind === "wall") {
    const a = (30 * Math.PI) / 180;
    if (e.wall === "west") return { x: (e.w * Math.sin(a)) / 2 + 1.8, y: e.y + (e.w * Math.cos(a)) / 2 + 0.6 };
    if (e.wall === "east") return { x: e.x - (e.w * Math.sin(a)) / 2 - 1.8, y: e.y + (e.w * Math.cos(a)) / 2 + 0.6 };
    return { x: e.x + e.w / 2, y: 1.6 };
  }
  return { x: e.x + e.w / 2, y: e.y + e.h + 1.2 };
}
