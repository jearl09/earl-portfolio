/* The five Play pieces: the copy the Play page prints and the museum reads
   out on its plaques. One place, so the two never drift. */

export interface Experiment {
  id: "blackhole" | "hourglass" | "meadow" | "wings" | "portrait";
  index: string;
  title: string;
  description: string;
  notes: [string, string][];
  sourceUrl: string;
}

const GH = "https://github.com/jearl09/earl-portfolio/blob/main/src/lib";

export const EXPERIMENTS: Experiment[] = [
  {
    id: "blackhole",
    index: "01",
    title: "Gargantua, in text",
    description:
      "An Interstellar-style black hole drawn entirely from characters. No 3D library: a hand-written field function decides how bright each cell is, picks a glyph from a density ramp, and a blurred additive pass makes the text glow. Move the mouse to tilt the view.",
    notes: [
      ["Render", "2D canvas, monospace glyphs, one string per row per colour"],
      ["Physics", "Shadow, photon ring, Doppler-beamed disk, lensed far side"],
      ["Motion", "Keplerian shear, shimmer, mouse parallax, bloom"],
      ["Weight", "Zero dependencies, pauses offscreen, honours reduced motion"],
    ],
    sourceUrl: `${GH}/blackhole.ts`,
  },
  {
    id: "hourglass",
    index: "02",
    title: "Hourglass",
    description:
      "A turned-wood hourglass rendered by casting a ray through every character cell and marching signed distance fields: no 3D library. The glass is a thin shell with a Fresnel rim, the sand volume is integrated so what leaves the top lands in the bottom, and the top bulb empties with the hour on your clock.",
    notes: [
      ["Render", "Orthographic rays, raymarched signed distance fields, 96 × 66 cells"],
      ["Model", "Caps, inset rings, three turned pillars, glass shell, volume-accurate sand"],
      ["Time", "Top bulb holds what is left of the hour; it flips over at :00"],
      ["Weight", "Zero dependencies, pauses offscreen, still frame under reduced motion"],
    ],
    sourceUrl: `${GH}/hourglass.ts`,
  },
  {
    id: "meadow",
    index: "03",
    title: "Meadow",
    description:
      "A field of blue flowers seen from grass height. Seven species are drawn from their real forms, each plant carries a depth that sets its size, brightness and draw order, and the whole thing is rasterised into characters every frame as it grows and moves in the wind.",
    notes: [
      ["Render", "Vector stems, leaves and petals rasterised into a character grid every frame"],
      ["Species", "Delphinium, aster, agapanthus, globe thistle, anemone, columbine, sea holly"],
      ["Depth", "Far plants sit at the horizon, small and faded; near blades overlap the blooms"],
      ["Motion", "Grass grows first, flowers open front to back, a breeze rolls left to right with a gust every nine seconds"],
    ],
    sourceUrl: `${GH}/meadow.ts`,
  },
  {
    id: "wings",
    index: "04",
    title: "Wings",
    description:
      "A photograph of a wing, mirrored into a pair and redrawn as text. Each frame the photo is warped over a three-bone rig so the wings beat slowly with the tips trailing, then every character cell averages what lies under it; feather edges and shafts turn into directional strokes, and the brightest cells bloom into the dark around them while a band of light sweeps root to tip.",
    notes: [
      ["Source", "A photograph of a wing, cleaned once: levels, gamma, cutoff and an unsharp mask"],
      ["Rig", "A mesh of 960 triangles skinned to shoulder, elbow and hand; the mirror image makes the left wing"],
      ["Render", "Each 5px cell averages the warped photo; strong gradients become / \\ | - strokes"],
      ["Shine", "The brightest cells bloom ivory into the dark around them; a band of light sweeps root to tip"],
    ],
    sourceUrl: `${GH}/wings.ts`,
  },
  {
    id: "portrait",
    index: "05",
    title: "Portrait",
    description:
      "A picture rebuilt from characters in the browser. The image is split into a grid the size of one monospace glyph, every cell averages its colours and picks a character by brightness, and an edge pass keeps the outlines. Move the mouse over it to scramble the characters.",
    notes: [
      ["Render", "Each cell averages the photo under it; brightness picks a glyph, the cell keeps the photo's colour"],
      ["Edges", "A Sobel pass turns strong gradients into / \\ | - strokes so outlines stay crisp"],
      ["Motion", "Characters decode in from the top when it scrolls into view; hover scrambles a ripple that settles back"],
      ["Weight", "Renders once and stays still; a single frame under reduced motion"],
    ],
    sourceUrl: `${GH}/asciiImage.ts`,
  },
];

export const experimentById = (id: Experiment["id"]) => EXPERIMENTS.find((e) => e.id === id)!;
