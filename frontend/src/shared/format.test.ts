import { describe, expect, it } from "vitest";
import {
  clock,
  count,
  DASH,
  duration,
  fixed,
  MINUS,
  NBSP,
  number,
  percent,
  percentChange,
  percentValue,
  plural,
  points,
  pointsChange,
  signed,
  unit,
} from "./format";

const machines = ["станок", "станка", "станков"] as const;
const parts = ["деталь", "детали", "деталей"] as const;
/** Readable expectations: "_" stands for the no-break space, "−" is the minus sign. */
const nb = (text: string) => text.replaceAll("_", NBSP);

describe("numbers", () => {
  it("groups thousands with a no-break space and uses the decimal comma", () => {
    expect(number(12345)).toBe(nb("12_345"));
    expect(number(1234567.891, 2)).toBe(nb("1_234_567,89"));
    expect(number(2.5, 1)).toBe("2,5");
    expect(number(2, 1)).toBe("2");
    expect(fixed(2, 1)).toBe("2,0");
    expect(number(0)).toBe("0");
  });
  it("writes the minus sign, and no minus for a rounded zero", () => {
    expect(number(-7.8, 1)).toBe(`${MINUS}7,8`);
    expect(number(-12345)).toBe(nb(`${MINUS}12_345`));
    expect(number(-0.04, 1)).toBe("0");
    expect(fixed(-0.04, 1)).toBe("0,0");
  });
  it("writes a signed difference", () => {
    expect(signed(4)).toBe("+4");
    expect(signed(-12)).toBe(`${MINUS}12`);
    expect(signed(0)).toBe("0");
    expect(signed(-0.2)).toBe("0");
    expect(signed(1234)).toBe(nb("+1_234"));
    expect(signed(null)).toBe(DASH);
  });
  it("rounds half away from zero", () => {
    expect(number(0.05, 1)).toBe("0,1");
    expect(number(0.04, 1)).toBe("0");
    expect(fixed(0.05, 1)).toBe("0,1");
    expect(number(2.5)).toBe("3");
  });
  it("gives a dash for no value", () => {
    for (const fn of [number, percent, pointsChange, percentChange, duration, clock, percentValue]) {
      expect(fn(null)).toBe(DASH);
      expect(fn(undefined)).toBe(DASH);
    }
    expect(number(Number.NaN)).toBe(DASH);
    expect(count(null, machines)).toBe(DASH);
    expect(unit(null, "ч")).toBe(DASH);
  });
  it("puts a no-break space between a number and its unit", () => {
    expect(unit(4.5, "ч", 1)).toBe(nb("4,5_ч"));
    expect(unit(1500, "КБ")).toBe(nb("1_500_КБ"));
  });
});

describe("percent", () => {
  it("is a share with a no-break space before the sign", () => {
    expect(percent(0.565, 1)).toBe(nb("56,5_%"));
    expect(percent(0.565)).toBe(nb("57_%"));
    expect(percent(0)).toBe(nb("0_%"));
    expect(percent(1)).toBe(nb("100_%"));
    expect(percent(0.0005, 1)).toBe(nb("0,1_%"));
    expect(percent(-0.078, 1)).toBe(nb(`${MINUS}7,8_%`));
    expect(percent(-0.0001, 1)).toBe(nb("0,0_%"));
    expect(percent(12.345, 1)).toBe(nb("1_234,5_%"));
    expect(percentValue(56.5, 1)).toBe(nb("56,5_%"));
  });
  it("changes carry their sign: percentage points and relative", () => {
    expect(pointsChange(-0.078)).toBe(nb(`${MINUS}7,8_п._п.`));
    expect(pointsChange(0.02)).toBe(nb("+2,0_п._п."));
    expect(pointsChange(0)).toBe(nb("0,0_п._п."));
    expect(pointsChange(-0.0004)).toBe(nb("0,0_п._п."));
    expect(points(0.1, 0)).toBe(nb("10_п._п."));
    expect(percentChange(0.125)).toBe(nb("+12,5_%"));
    expect(percentChange(-0.03)).toBe(nb(`${MINUS}3,0_%`));
  });
});

describe("plural forms", () => {
  it.each([
    [0, "станков"],
    [1, "станок"],
    [2, "станка"],
    [4, "станка"],
    [5, "станков"],
    [11, "станков"],
    [12, "станков"],
    [14, "станков"],
    [21, "станок"],
    [22, "станка"],
    [101, "станок"],
    [111, "станков"],
    [1.5, "станка"],
    [-1, "станок"],
  ])("%s %s", (n, word) => {
    expect(plural(n, machines)).toBe(word);
  });
  it("counts with the number formatted", () => {
    expect(count(3, machines)).toBe(nb("3_станка"));
    expect(count(12345, parts)).toBe(nb("12_345_деталей"));
    expect(count(21, parts)).toBe(nb("21_деталь"));
    expect(count(0, parts)).toBe(nb("0_деталей"));
  });
});

describe("durations", () => {
  it.each([
    [0, "0_с"],
    [1, "1_с"],
    [45, "45_с"],
    [59.4, "59_с"],
    [59.6, "1_мин"],
    [240, "4_мин"],
    [269, "4_мин"],
    [271, "5_мин"],
    [3599, "1_ч"],
    [3600, "1_ч"],
    [4320, "1_ч 12_мин"],
    [86399, "1_д"],
    [86400 * 3 + 3600 * 4, "3_д 4_ч"],
    [86400 * 101, "101_д"],
    [-5, "0_с"],
  ])("%s s -> %s", (seconds, text) => {
    expect(duration(seconds)).toBe(nb(text)); // a normal space between the two units: a line may break there
  });
  it("precise: the seconds below an hour", () => {
    expect(duration(275, true)).toBe(nb("4_мин 35_с"));
    expect(duration(240, true)).toBe(nb("4_мин"));
    expect(duration(45, true)).toBe(nb("45_с"));
    expect(duration(4325, true)).toBe(nb("1_ч 12_мин"));
  });
  it("a counter to the second", () => {
    expect(clock(0)).toBe("00:00:00");
    expect(clock(4325)).toBe("01:12:05");
    expect(clock(59.9)).toBe("00:00:59");
    expect(clock(100 * 3600 + 1)).toBe("100:00:01");
    expect(clock(-3)).toBe("00:00:00");
  });
});
