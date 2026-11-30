/**
 * Layout of the shop-floor TV: how big the root font is and whether the tiles must be compact.
 *
 * All sizes are in rem. On the TV page the root font follows the screen (16 px on 1920×1080, 32 px on
 * 3840×2160), so a 4K television that renders at its native resolution shows the same picture as a Full HD one,
 * and it follows the number of machines: a few machines get larger tiles (up to ``MAX_SCALE``), as long as all of
 * them fit on one screen without scrolling (nobody scrolls a TV). When the normal tiles do not fit even at the
 * base size, the tiles are compact: smaller name and figures, the state still large.
 */

// the minimum width keeps the figures of a normal tile on one line ("ПРОГРАММА · ДЕТАЛИ · OEE"), the heights are
// those of the rendered tiles (DashboardPage sets them as min-height)
export const TILE = {
  normal: { minWidth: 37, height: 18.5 },
  compact: { minWidth: 22.5, height: 12 },
} as const;
export const GAP = 1.25; // between tiles
export const PADDING = 1.25; // around the board
export const HEADER = 4; // the name of an area above its tiles and the space after the area
export const MAX_SCALE = 1.6; // a few machines: tiles at most this much larger than the base

/** Root font size of the TV page, px: proportional to 1920×1080, at least 16. */
export function rootFontPx(width: number, height: number): number {
  return Math.min(48, Math.max(16, Math.min(width / 120, height / 67.5)));
}

/** Columns of an auto-fill grid with this minimum tile width (the same rule as CSS minmax). */
export function columns(widthRem: number, minWidth: number): number {
  return Math.max(1, Math.floor((widthRem - 2 * PADDING + GAP) / (minWidth + GAP)));
}

/** Height of the board, rem: every area has its header and its rows of tiles. */
export function boardHeight(widthRem: number, kind: keyof typeof TILE, groups: number[]): number {
  const tile = TILE[kind];
  const cols = columns(widthRem, tile.minWidth);
  const rows = groups.map((n) => Math.ceil(n / cols));
  return (
    2 * PADDING + groups.length * HEADER + rows.reduce((sum, r) => sum + r * tile.height + Math.max(0, r - 1) * GAP, 0)
  );
}

export interface Layout {
  compact: boolean;
  rootPx: number; // the root font of the page
  columns: number;
}

/**
 * The largest tiles that fit on the screen: normal ones scaled from ``MAX_SCALE`` down to 1, else compact ones
 * the same way; if even compact tiles at the base size do not fit, compact at the base size (the page scrolls).
 * ``groups``: the number of machines of each area shown.
 */
export function chooseLayout(width: number, height: number, groups: number[]): Layout {
  const base = rootFontPx(width, height);
  for (const kind of ["normal", "compact"] as const) {
    for (let step = Math.round((MAX_SCALE - 1) * 50); step >= 0; step--) {
      const rem = base * (1 + step / 50);
      if (boardHeight(width / rem, kind, groups) <= height / rem)
        return { compact: kind === "compact", rootPx: rem, columns: columns(width / rem, TILE[kind].minWidth) };
    }
  }
  return { compact: true, rootPx: base, columns: columns(width / base, TILE.compact.minWidth) };
}
