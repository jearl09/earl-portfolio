import { describe, it, expect } from "vitest";
import { blit, makeGrid, overRgb, rgb, scaleRgb, sizeGrid } from "@/lib/grid";
import { createBlackHoleCore } from "@/lib/blackhole";
import { createHourglassCore } from "@/lib/hourglass";
import { createMeadowCore } from "@/lib/meadow";

describe("grid", () => {
  it("packs and scales colours", () => {
    expect(rgb(255, 0, 16)).toBe(0xff0010);
    expect(rgb(300, -5, 16.7)).toBe(0xff0010);
    expect(scaleRgb(0x804020, 0.5)).toBe(0x402010);
    expect(overRgb(0xffffff, 0x000000, 0.5)).toBe(0x7f7f7f);
  });

  it("reuses a grid of the same size and clears it", () => {
    const g = makeGrid(4, 3);
    g.ch[5] = 65;
    const same = sizeGrid(g, 4, 3);
    expect(same).toBe(g);
    expect(same.ch[5]).toBe(0);
    const other = sizeGrid(g, 5, 3);
    expect(other).not.toBe(g);
    expect(other.ch.length).toBe(15);
  });

  it("blits only non-empty cells and clips at the edges", () => {
    const src = makeGrid(2, 2);
    src.ch.set([65, 0, 66, 67]);
    src.fg.set([1, 0, 2, 3]);
    const dst = makeGrid(3, 3);
    dst.ch[0] = 90;
    blit(src, dst, -1, 0); // left column falls off
    expect(dst.ch[0]).toBe(90); // src[0,1] is empty, dst keeps its glyph
    expect(dst.ch[3]).toBe(67);
    expect(dst.fg[3]).toBe(3);
    blit(src, dst, 2, 2); // only the top-left cell lands
    expect(dst.ch[8]).toBe(65);
  });
});

describe("cores render into an arbitrary sub-grid", () => {
  it("black hole fills a 40×20 grid with disk glyphs and nothing in the shadow", () => {
    const core = createBlackHoleCore({ starDensity: 0 });
    core.resize(40, 20, 6, 10);
    const g = makeGrid(40, 20);
    core.render(g, 1.5);
    let lit = 0;
    for (let i = 0; i < g.ch.length; i++) if (g.ch[i]) lit++;
    expect(lit).toBeGreaterThan(100);
    // the centre cell sits inside the event horizon
    expect(g.ch[10 * 40 + 20]).toBe(0);
  });

  it("hourglass draws into a 32×24 grid and reports stats", () => {
    const core = createHourglassCore({ particleCount: 0 });
    core.resize(32, 24, 6, 10);
    const g = makeGrid(32, 24);
    const stats = core.render(g, Date.parse("2026-01-01T10:30:00"), 0, 0.6, true);
    let lit = 0;
    for (let i = 0; i < g.ch.length; i++) if (g.ch[i]) lit++;
    expect(lit).toBeGreaterThan(50);
    expect(stats.leftLabel).toBe("LEFT THIS HOUR");
    expect(stats.left).toBe("30:00");
  });

  it("meadow grows into a 60×30 grid and stays inside it", () => {
    const core = createMeadowCore();
    core.resize(60, 30, 4, 7);
    const g = makeGrid(60, 30);
    core.render(g, 1000, true);
    let lit = 0;
    for (let i = 0; i < g.ch.length; i++) if (g.ch[i]) lit++;
    expect(lit).toBeGreaterThan(200);
    expect(g.ch.length).toBe(1800);
  });
});
