import { describe, expect, it } from "vitest";
import { contrast, DARK_TEXT, luminance, MIN_CONTRAST, SHOPFLOOR, textOn, WHITE_TEXT } from "./contrast";
import { STATE_COLORS } from "./states";

describe("contrast (WCAG 2.x)", () => {
  it("is computed as the standard says", () => {
    expect(luminance("#ffffff")).toBeCloseTo(1, 5);
    expect(luminance("#000000")).toBeCloseTo(0, 5);
    expect(contrast("#ffffff", "#000000")).toBeCloseTo(21, 5);
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5); // order does not matter
    expect(contrast("#777777", "#777777")).toBeCloseTo(1, 5);
    // the figures of the task: white on the tiles of RUN and IDLE was below the minimum
    expect(contrast(WHITE_TEXT, STATE_COLORS.RUN)).toBeCloseTo(2.28, 2);
    expect(contrast(WHITE_TEXT, STATE_COLORS.IDLE)).toBeCloseTo(1.92, 2);
  });

  it("rejects what is not a colour", () => {
    expect(() => luminance("red")).toThrow();
  });
});

describe("text on the state colours", () => {
  it.each(Object.entries(STATE_COLORS))("%s %s: the chosen text reaches 4.5:1 and 3:1 for large text", (_, colour) => {
    const text = textOn(colour);
    expect([DARK_TEXT, WHITE_TEXT]).toContain(text);
    expect(contrast(text, colour)).toBeGreaterThanOrEqual(MIN_CONTRAST.normal);
    expect(contrast(text, colour)).toBeGreaterThanOrEqual(MIN_CONTRAST.large);
    // and it is the better of the two
    const other = text === DARK_TEXT ? WHITE_TEXT : DARK_TEXT;
    expect(contrast(text, colour)).toBeGreaterThanOrEqual(contrast(other, colour));
  });

  it("is dark on the light states and white on grey", () => {
    for (const state of ["RUN", "IDLE", "STOP", "ALARM", "SETUP"]) expect(textOn(STATE_COLORS[state])).toBe(DARK_TEXT);
    expect(textOn(STATE_COLORS.OFFLINE)).toBe(WHITE_TEXT);
  });
});

describe("text on the other colours of the shop-floor screens", () => {
  it.each([
    ["neutral", SHOPFLOOR.neutral],
    ["neutralDark", SHOPFLOOR.neutralDark],
    ["scrap", SHOPFLOOR.scrap],
    ["collision", SHOPFLOOR.collision],
  ])("buttons %s: 4.5:1", (_, colour) => {
    expect(contrast(textOn(colour), colour)).toBeGreaterThanOrEqual(MIN_CONTRAST.normal);
  });

  it.each([
    ["chip", SHOPFLOOR.chip],
    ["panel", SHOPFLOOR.neutralDark],
  ])("the difference to the plan on the %s: 4.5:1 for every sign", (_, background) => {
    for (const colour of [SHOPFLOOR.ahead, SHOPFLOOR.behind, SHOPFLOOR.even])
      expect(contrast(colour, background)).toBeGreaterThanOrEqual(MIN_CONTRAST.normal);
  });
});
