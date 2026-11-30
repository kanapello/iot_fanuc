import { describe, expect, it } from "vitest";
import { boardHeight, chooseLayout, columns, MAX_SCALE, rootFontPx, TILE } from "./layout";

const SCREENS = [
  [1920, 1080],
  [3840, 2160],
] as const;

describe("the TV layout", () => {
  it("scales the base font with the screen", () => {
    expect(rootFontPx(1920, 1080)).toBe(16);
    expect(rootFontPx(3840, 2160)).toBe(32);
    expect(rootFontPx(1366, 768)).toBe(16); // never smaller than the browser default
    expect(rootFontPx(1080, 1920)).toBe(16); // a portrait screen: by its width
  });

  it("counts columns as an auto-fill grid does", () => {
    expect(columns(120, TILE.normal.minWidth)).toBe(3);
    expect(columns(120, TILE.compact.minWidth)).toBe(5);
  });

  it.each(SCREENS)("%i×%i: 3 and 8 machines get normal tiles, 20 compact ones, all on one screen", (width, height) => {
    for (const [n, compact] of [
      [3, false],
      [8, false],
      [20, true],
    ] as const) {
      const layout = chooseLayout(width, height, [n]);
      expect(layout.compact, `${n} machines`).toBe(compact);
      const rem = layout.rootPx;
      expect(boardHeight(width / rem, compact ? "compact" : "normal", [n])).toBeLessThanOrEqual(height / rem);
      expect(layout.columns).toBeGreaterThanOrEqual(compact ? 5 : 2);
    }
  });

  it("a few machines get larger tiles, many machines the base size", () => {
    const base = rootFontPx(1920, 1080);
    const few = chooseLayout(1920, 1080, [3]);
    const many = chooseLayout(1920, 1080, [20]);
    expect(few.rootPx).toBeGreaterThan(base * 1.2);
    expect(few.rootPx).toBeLessThanOrEqual(base * MAX_SCALE);
    expect(many.rootPx).toBeLessThan(base * 1.1);
  });

  it("Full HD and 4K: the same picture, twice the pixels", () => {
    for (const n of [3, 8, 20]) {
      const hd = chooseLayout(1920, 1080, [n]);
      const uhd = chooseLayout(3840, 2160, [n]);
      expect(uhd.compact).toBe(hd.compact);
      expect(uhd.columns).toBe(hd.columns);
      expect(uhd.rootPx).toBeCloseTo(hd.rootPx * 2, 5);
    }
  });

  it("counts the header and rows of every area", () => {
    // two areas: their headers and rows add up — 2 × 3 machines fit as normal tiles, 2 × 4 do not
    expect(chooseLayout(1920, 1080, [3, 3]).compact).toBe(false);
    expect(chooseLayout(1920, 1080, [4, 4]).compact).toBe(true);
  });

  it("too many even for compact tiles: compact at the base size, the page scrolls", () => {
    const layout = chooseLayout(1920, 1080, [60]);
    expect(layout).toEqual({ compact: true, rootPx: 16, columns: 5 });
  });
});
