/**
 * Every number shown to a user goes through this module, so that every screen writes them alike and as
 * Russian typography wants: decimal comma, thin groups of thousands ("12 345"), a no-break space before
 * "%" and units, a real minus sign (U+2212), plural forms of the counted words.
 *
 * Nothing here returns a value for "no data": null, undefined and NaN give "—".
 */

export const DASH = "—";
export const NBSP = " ";
export const MINUS = "−";

const missing = (value: number | null | undefined): value is null | undefined =>
  value === null || value === undefined || Number.isNaN(value);

const cache = new Map<string, Intl.NumberFormat>();
function formatter(options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = JSON.stringify(options);
  let found = cache.get(key);
  if (!found) {
    found = new Intl.NumberFormat("ru-RU", options);
    cache.set(key, found);
  }
  return found;
}

/** Intl writes a hyphen-minus; typography wants the minus sign. A value rounded to zero has no sign at all. */
const typeset = (text: string) => text.replace(/^-(?=[0,\u00A0%]*$)/, "").replace(/-/g, MINUS);

/** 12345 -> "12 345"; 2.5 -> "2,5"; digits = the most decimals (trailing zeros dropped). */
export function number(value: number | null | undefined, digits = 0): string {
  if (missing(value)) return DASH;
  return typeset(formatter({ maximumFractionDigits: digits }).format(value));
}

/** Exactly ``digits`` decimals: fixed(2, 1) -> "2,0". */
export function fixed(value: number | null | undefined, digits: number): string {
  if (missing(value)) return DASH;
  return typeset(formatter({ minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value));
}

/** A signed difference: +4, −12, 0 (zero has no sign). */
export function signed(value: number | null | undefined, digits = 0): string {
  if (missing(value)) return DASH;
  return typeset(formatter({ signDisplay: "exceptZero", maximumFractionDigits: digits }).format(value));
}

/** A share 0..1 as percent: percent(0.565, 1) -> "56,5 %". */
export function percent(fraction: number | null | undefined, digits = 0): string {
  if (missing(fraction)) return DASH;
  return typeset(
    formatter({
      style: "percent",
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(fraction),
  );
}

/** A value already in percent (0..100, e.g. an axis of ECharts): 56.5 -> "56,5 %". */
export const percentValue = (value: number | null | undefined, digits = 0) =>
  missing(value) ? DASH : percent(value / 100, digits);

/** Percentage points, no sign: points(0.1, 0) -> "10 п. п." (a threshold). */
export function points(fraction: number | null | undefined, digits = 1): string {
  if (missing(fraction)) return DASH;
  return `${fixed(fraction * 100, digits)}${NBSP}п.${NBSP}п.`;
}

/** A change of a share in percentage points: −0.078 -> "−7,8 п. п.", 0.02 -> "+2,0 п. п.", 0 -> "0,0 п. п.". */
export function pointsChange(fraction: number | null | undefined, digits = 1): string {
  if (missing(fraction)) return DASH;
  const value = formatter({
    signDisplay: "exceptZero",
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(fraction * 100);
  return `${typeset(value)}${NBSP}п.${NBSP}п.`;
}

/** A relative change: 0.125 -> "+12,5 %", −0.03 -> "−3,0 %". */
export function percentChange(fraction: number | null | undefined, digits = 1): string {
  if (missing(fraction)) return DASH;
  return typeset(
    formatter({
      style: "percent",
      signDisplay: "exceptZero",
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(fraction),
  );
}

/** A number with its unit: unit(4.5, "ч", 1) -> "4,5 ч". */
export const unit = (value: number | null | undefined, name: string, digits = 0) =>
  missing(value) ? DASH : `${number(value, digits)}${NBSP}${name}`;

// ---------------------------------------------------------------- plural forms

/** [one, few, many]: ["станок", "станка", "станков"]. */
export type Forms = readonly [string, string, string];

const rules = new Intl.PluralRules("ru");

/** The form of the word for n: plural(21, machines) -> "станок", plural(2, ...) -> "станка". */
export function plural(n: number, forms: Forms): string {
  switch (rules.select(n)) {
    case "one":
      return forms[0];
    case "few":
      return forms[1];
    case "many":
      return forms[2];
    default:
      return forms[1]; // fractions: "1,5 станка"
  }
}

/** A count with its word: count(3, machines) -> "3 станка", count(12345, parts) -> "12 345 деталей". */
export function count(n: number | null | undefined, forms: Forms, digits = 0): string {
  if (missing(n)) return DASH;
  return `${number(n, digits)}${NBSP}${plural(n, forms)}`;
}

// ---------------------------------------------------------------- durations

const UNITS = { s: "с", min: "мин", h: "ч", d: "д" };
const pair = (a: number, aName: string, b: number, bName: string) =>
  b ? `${a}${NBSP}${aName} ${b}${NBSP}${bName}` : `${a}${NBSP}${aName}`;

/**
 * A duration in words, two units at most: "45 с", "4 мин", "1 ч 12 мин", "3 д 4 ч".
 * Rounded to the smaller unit shown; negative is taken as 0. ``precise`` keeps the seconds below an hour
 * ("4 мин 35 с"): for cycle times, where the seconds matter.
 */
export function duration(seconds: number | null | undefined, precise = false): string {
  if (missing(seconds)) return DASH;
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `${total}${NBSP}${UNITS.s}`;
  if (precise && total < 3600) return pair(Math.floor(total / 60), UNITS.min, total % 60, UNITS.s);
  const minutes = Math.round(total / 60);
  if (minutes < 60) return `${minutes}${NBSP}${UNITS.min}`;
  if (minutes < 24 * 60) return pair(Math.floor(minutes / 60), UNITS.h, minutes % 60, UNITS.min);
  const hours = Math.round(total / 3600);
  return pair(Math.floor(hours / 24), UNITS.d, hours % 24, UNITS.h);
}

/**
 * A running counter to the second: "01:12:05" (hours:minutes:seconds), hours grow past 99 as needed.
 * The place that shows it labels the units (t.units.clock), the format alone does not say them.
 */
export function clock(seconds: number | null | undefined): string {
  if (missing(seconds)) return DASH;
  const s = Math.max(0, Math.floor(seconds));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}
