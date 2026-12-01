/**
 * The period of the overview said as people say it, in the time zone of the site: "Сегодня, 00:00 — сейчас",
 * "Вчера", "24–30 ноября", "28 ноября — 4 декабря", "Смена «Дневная», 08:00 — сейчас"; and its freshness,
 * "обновлено 15:14".
 */
import type { Overview } from "../../api/client";
import { t } from "../../shared/i18n";

type Period = Pick<Overview["period"], "key" | "from" | "to" | "now" | "shift_name" | "timezone" | "step">;

const formatters = new Map<string, Intl.DateTimeFormat>();
function format(options: Intl.DateTimeFormatOptions, moment: number): Intl.DateTimeFormatPart[] {
  const key = JSON.stringify(options);
  let found = formatters.get(key);
  if (!found) {
    found = new Intl.DateTimeFormat("ru-RU", options);
    formatters.set(key, found);
  }
  return found.formatToParts(new Date(moment));
}
const part = (parts: Intl.DateTimeFormatPart[], type: string) => parts.find((p) => p.type === type)?.value ?? "";

/** "15:14" in the zone. */
export function clockTime(iso: string | number, timeZone: string): string {
  const moment = typeof iso === "number" ? iso : Date.parse(iso);
  const parts = format({ hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }, moment);
  return `${part(parts, "hour")}:${part(parts, "minute")}`;
}

interface Day {
  day: string;
  month: string; // genitive: "ноября"
  year: string;
}
function dayOf(moment: number, timeZone: string): Day {
  const parts = format({ day: "numeric", month: "long", year: "numeric", timeZone }, moment);
  return { day: part(parts, "day"), month: part(parts, "month"), year: part(parts, "year") };
}

/** "29 ноября" (the year only when it is not the current one). */
export function dayLabel(iso: string | number, timeZone: string, now: number): string {
  const d = dayOf(typeof iso === "number" ? iso : Date.parse(iso), timeZone);
  return d.year === dayOf(now, timeZone).year ? `${d.day} ${d.month}` : `${d.day} ${d.month} ${d.year}`;
}

/** Days from the first to the last: "24–30 ноября", "28 ноября — 4 декабря", "29 декабря 2026 — 4 января 2027". */
export function dayRange(first: number, last: number, timeZone: string, now: number): string {
  const a = dayOf(first, timeZone);
  const b = dayOf(last, timeZone);
  const thisYear = dayOf(now, timeZone).year;
  if (a.year !== b.year) return `${a.day} ${a.month} ${a.year} — ${b.day} ${b.month} ${b.year}`;
  const year = a.year === thisYear ? "" : ` ${a.year}`;
  if (a.month === b.month)
    return a.day === b.day ? `${a.day} ${a.month}${year}` : `${a.day}–${b.day} ${b.month}${year}`;
  return `${a.day} ${a.month} — ${b.day} ${b.month}${year}`;
}

/** The period in words. */
export function periodLabel(period: Period): string {
  const { from, to, now, timezone } = period;
  const start = Date.parse(from);
  const end = Date.parse(to);
  const current = Date.parse(now);
  const running = end > current;
  const p = t.overview.periodText;
  switch (period.key) {
    case "today":
      return `${p.today}, ${clockTime(from, timezone)} — ${running ? p.now : clockTime(to, timezone)}`;
    case "yesterday":
      return p.yesterday;
    case "shift": {
      if (!period.shift_name || end <= start) return t.overview.periods.shift;
      const times = running
        ? `${clockTime(from, timezone)} — ${p.now}`
        : `${clockTime(from, timezone)}–${clockTime(to, timezone)}`;
      return `${p.shift} «${period.shift_name}», ${times}`;
    }
    default:
      // whole days of the site: the last one is the day before ``to``
      return dayRange(start, end - 1, timezone, current);
  }
}

/** "обновлено 15:14": the moment the figures are for. */
export function updatedLabel(period: Pick<Period, "now" | "timezone">): string {
  return `${t.overview.periodText.updated} ${clockTime(period.now, period.timezone)}`;
}

/** A bucket of the chart said for the tooltip: "14:00–15:00" or "29 ноября". */
export function bucketLabel(
  bucket: { from: string; to: string },
  period: Pick<Period, "step" | "timezone" | "now">,
): string {
  if (period.step === "hour")
    return `${clockTime(bucket.from, period.timezone)}–${clockTime(bucket.to, period.timezone)}`;
  return dayLabel(bucket.from, period.timezone, Date.parse(period.now));
}

/** The two ends of a timeline of the period: "00:00" … "сейчас", "24 ноября" … "30 ноября". */
export function edgeLabels(period: Period): [string, string] {
  const { from, to, now, timezone, step } = period;
  const current = Date.parse(now);
  const running = Date.parse(to) > current;
  if (step === "hour")
    return [clockTime(from, timezone), running ? t.overview.periodText.now : clockTime(to, timezone)];
  return [
    dayLabel(from, timezone, current),
    running ? t.overview.periodText.now : dayLabel(Date.parse(to) - 1, timezone, current),
  ];
}
