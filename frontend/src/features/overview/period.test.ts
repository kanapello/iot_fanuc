import { describe, expect, it } from "vitest";
import { bucketLabel, clockTime, dayRange, edgeLabels, periodLabel, updatedLabel } from "./period";

const MSK = "Europe/Moscow";
// 1 December 2026, 15:14 in Moscow
const NOW = "2026-12-01T12:14:00Z";
const day = (iso: string) => Date.parse(iso);

describe("the period in words", () => {
  it("today: from midnight until now", () => {
    const period = {
      key: "today",
      from: "2026-11-30T21:00:00Z",
      to: "2026-12-01T21:00:00Z",
      now: NOW,
      shift_name: null,
      timezone: MSK,
      step: "hour",
    } as const;
    expect(periodLabel(period)).toBe("Сегодня, 00:00 — сейчас");
    expect(updatedLabel(period)).toBe("обновлено 15:14");
    expect(edgeLabels(period)).toEqual(["00:00", "сейчас"]);
  });

  it("yesterday", () => {
    const period = {
      key: "yesterday",
      from: "2026-11-29T21:00:00Z",
      to: "2026-11-30T21:00:00Z",
      now: NOW,
      shift_name: null,
      timezone: MSK,
      step: "hour",
    } as const;
    expect(periodLabel(period)).toBe("Вчера");
    expect(edgeLabels(period)).toEqual(["00:00", "00:00"]);
  });

  it("7 and 30 days: whole days of the site, the year only when it is not this one", () => {
    const week = {
      key: "7d",
      from: "2026-11-24T21:00:00Z",
      to: "2026-12-01T21:00:00Z",
      now: NOW,
      shift_name: null,
      timezone: MSK,
      step: "day",
    } as const;
    expect(periodLabel(week)).toBe("25 ноября — 1 декабря");
    expect(edgeLabels(week)).toEqual(["25 ноября", "сейчас"]);
    const month = { ...week, key: "30d", from: "2026-11-01T21:00:00Z" } as const;
    expect(periodLabel(month)).toBe("2 ноября — 1 декабря");
  });

  it("day ranges", () => {
    expect(dayRange(day("2026-11-23T21:00:00Z"), day("2026-11-30T20:59:59Z"), MSK, day(NOW))).toBe("24–30 ноября");
    expect(dayRange(day("2026-11-27T21:00:00Z"), day("2026-12-04T20:59:59Z"), MSK, day(NOW))).toBe(
      "28 ноября — 4 декабря",
    );
    expect(dayRange(day("2026-12-28T21:00:00Z"), day("2027-01-03T20:59:59Z"), MSK, day(NOW))).toBe(
      "29 декабря 2026 — 3 января 2027",
    );
    expect(dayRange(day("2025-11-23T21:00:00Z"), day("2025-11-30T20:59:59Z"), MSK, day(NOW))).toBe("24–30 ноября 2025");
    expect(dayRange(day("2026-11-29T21:00:00Z"), day("2026-11-30T20:59:59Z"), MSK, day(NOW))).toBe("30 ноября");
  });

  it("the shift: running or over", () => {
    const shift = {
      key: "shift",
      from: "2026-12-01T05:00:00Z",
      to: "2026-12-01T17:00:00Z",
      now: NOW,
      shift_name: "Дневная",
      timezone: MSK,
      step: "hour",
    } as const;
    expect(periodLabel(shift)).toBe("Смена «Дневная», 08:00 — сейчас");
    expect(periodLabel({ ...shift, now: "2026-12-01T18:00:00Z" })).toBe("Смена «Дневная», 08:00–20:00");
    expect(periodLabel({ ...shift, shift_name: null, to: shift.from })).toBe("Текущая смена"); // no shifts on the site
  });

  it("speaks in the time zone of the site, not of the browser", () => {
    expect(clockTime(NOW, MSK)).toBe("15:14");
    expect(clockTime(NOW, "UTC")).toBe("12:14");
    expect(clockTime(NOW, "Asia/Yekaterinburg")).toBe("17:14");
  });

  it("buckets of the chart", () => {
    const hourly = { step: "hour", timezone: MSK, now: NOW } as const;
    expect(bucketLabel({ from: "2026-12-01T11:00:00Z", to: "2026-12-01T12:00:00Z" }, hourly)).toBe("14:00–15:00");
    const daily = { step: "day", timezone: MSK, now: NOW } as const;
    expect(bucketLabel({ from: "2026-11-28T21:00:00Z", to: "2026-11-29T21:00:00Z" }, daily)).toBe("29 ноября");
  });
});
