/**
 * Text on a coloured background (WCAG 2.x): the state colours are the owner's palette and do not change, so the
 * colour of the text on them is chosen by contrast — dark or white, whichever reads better.
 *
 * Minimum contrast: 4.5:1 for ordinary text, 3:1 for large text (≥ 24 px, or ≥ 18.66 px bold). A tile or a
 * button carries both, so the text colour is chosen once for the background and must reach 4.5:1.
 */

/** The dark text: the background of the application (Tailwind slate-950). */
export const DARK_TEXT = "#020617";
export const WHITE_TEXT = "#ffffff";

export const MIN_CONTRAST = { normal: 4.5, large: 3 } as const;

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** Relative luminance of "#rrggbb" (WCAG 2.x). */
export function luminance(hex: string): number {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) throw new Error(`not a colour: ${hex}`);
  const n = Number.parseInt(match[1], 16);
  return 0.2126 * channel(n >> 16) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}

/** Contrast ratio of two colours, 1..21. */
export function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/** Dark or white text for this background: the one with the higher contrast. */
export function textOn(background: string): string {
  return contrast(background, DARK_TEXT) >= contrast(background, WHITE_TEXT) ? DARK_TEXT : WHITE_TEXT;
}

/**
 * Fixed colours of the shop-floor screens other than the states: buttons of the operator, the chip of a
 * difference to the plan. Kept here so that the test checks their text as well.
 */
export const SHOPFLOOR = {
  neutral: "#334155", // reason buttons, secondary actions (slate-700): colour means nothing
  neutralDark: "#1e293b", // panels (slate-800)
  scrap: "#be123c", // "Брак" (rose-700)
  collision: "#6b21a8", // "Столкновение" (purple-800)
  chip: DARK_TEXT, // the chip of a difference on a coloured tile
  ahead: "#6ee7b7", // a difference above the plan on a dark chip / panel (emerald-300)
  behind: "#fca5a5", // a difference below the plan (red-300)
  even: "#e2e8f0", // exactly on the plan (slate-200)
} as const;
