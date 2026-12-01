import { expect, test } from "@playwright/test";
import { apiGet, apiToken, BASE_URL, signedIn, USERS } from "./helpers";

// Reasons of past stops on the page «Простои» (ADR 0016): a master chooses stops and gives them one reason;
// the time without a reason drops by their hours in the Pareto and on the overview.

interface Episode {
  machine_id: number;
  start_ts: string;
  end_ts: string | null;
  open: boolean;
  duration_s: number;
  status: "none" | "partial" | "full";
}
interface Summary {
  min_duration_s: number;
  unexplained: { count: number; duration_s: number };
}
interface Episodes {
  from: string;
  now: string;
  summary: Summary;
  episodes: Episode[];
}
interface Reason {
  id: number;
  name: string;
  children?: Reason[];
}

const keyOf = (e: Episode) => `${e.machine_id}|${e.start_ts}`;
const closedWithout = (list: Episodes) => list.episodes.filter((e) => e.status === "none" && !e.open);

/** A stack used before (make e2e keep=1) may have no stops without a reason left: take the reasons off two. */
async function freeTwoStops(token: string, site: number): Promise<void> {
  const all = await apiGet<Episodes>(`/downtime/episodes?period=7d&site_id=${site}`, token);
  for (const e of all.episodes.filter((x) => !x.open && x.status !== "none").slice(0, 2)) {
    const span = `from=${encodeURIComponent(e.start_ts)}&to=${encodeURIComponent(e.end_ts ?? "")}`;
    const given = await apiGet<{ id: number }[]>(`/annotations?${span}&machine_id=${e.machine_id}`, token);
    for (const a of given) {
      const response = await fetch(`${BASE_URL}/api/v1/annotations/${a.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) throw new Error(`DELETE /annotations/${a.id}: ${response.status}`);
    }
  }
}
const withoutReason = (pareto: { reason_id: number | null; duration_s: number }[]) =>
  pareto.filter((r) => r.reason_id === null).reduce((sum, r) => sum + r.duration_s, 0);

test("two stops get a reason: the Pareto and the overview «Без причины» drop by their hours", async ({ browser }) => {
  const token = await apiToken(USERS.master);
  const site = (await apiGet<{ sites: { id: number }[] }>("/auth/me", token)).sites[0].id;
  const stops = `/downtime/episodes?period=7d&site_id=${site}&unexplained_only=true`;
  let before = await apiGet<Episodes>(stops, token);
  if (closedWithout(before).length < 2) {
    await freeTwoStops(token, site);
    before = await apiGet<Episodes>(stops, token);
  }
  const picked = closedWithout(before).slice(0, 2);
  expect(picked, "the history of the stack has stops without a reason").toHaveLength(2);
  const hours = picked.reduce((sum, e) => sum + e.duration_s, 0);
  // the Pareto of the spans of the chosen stops only: other tests give and take reasons elsewhere meanwhile
  const pareto = async () => {
    let total = 0;
    for (const e of picked) {
      const span = `from=${encodeURIComponent(e.start_ts)}&to=${encodeURIComponent(e.end_ts ?? "")}`;
      total += withoutReason(await apiGet(`/reports/pareto?${span}&machine_id=${e.machine_id}`, token));
    }
    return total;
  };
  const paretoBefore = await pareto();
  const overview = `/overview?period=7d&site_id=${site}`;
  const started = Date.now();
  const overviewBefore = (await apiGet<{ downtime: { unexplained: { episodes: Summary } } }>(overview, token)).downtime
    .unexplained.episodes;
  const going = before.episodes.filter((e) => e.status === "none" && e.open).length; // these grow meanwhile
  const groups = await apiGet<Reason[]>(`/reasons?site_id=${site}`, token);
  const group = groups.find((g) => g.children?.length);
  if (!group?.children) throw new Error("no reasons on the site");
  const reason = group.children[0];

  // from the overview: «Без причины» says the threshold and leads to the page with the period chosen there
  const page = await signedIn(browser, USERS.master);
  await page.goto("/");
  const row = page.getByTestId("without-reason");
  await expect(row).toContainText(/от 5\sмин/);
  await page.getByRole("button", { name: "7 дней" }).click();
  const link = row.getByRole("link", { name: /Разметить \d+\sпросто/ });
  await expect(link).toHaveAttribute("href", `/downtime?period=7d&site=${site}&missing=1`);
  await link.click();
  await expect(page).toHaveURL(/\/downtime\?period=7d&site=\d+&missing=1/);
  await expect(page.getByRole("heading", { name: "Простои" })).toBeVisible();
  await expect(page.getByTestId("downtime-counter")).toContainText("Не размечено:");
  await expect(page.getByTestId("downtime-counter")).toContainText(/простои от 5\sмин/);
  for (const e of picked)
    await page
      .locator(`[data-key="${keyOf(e)}"]`)
      .getByRole("checkbox")
      .check();
  await expect(page.getByTestId("action-bar")).toContainText("Выбрано: 2");
  await page.getByRole("button", { name: "Указать причину" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(/Причина для 2\sпростоев/);
  await dialog.getByLabel("Комментарий (необязательно)").fill("e2e: разметка задним числом");
  await dialog.getByRole("button", { name: group.name }).click();
  await dialog.getByRole("button", { name: reason.name, exact: true }).click();
  await expect(page.getByTestId("notice")).toHaveText(/^Причина указана: 2\sпростоя$/);
  await expect(dialog).toHaveCount(0);
  for (const e of picked) await expect(page.locator(`[data-key="${keyOf(e)}"]`)).toHaveCount(0); // only those missing

  // the Pareto: exactly their hours less without a reason
  const paretoAfter = await pareto();
  expect(paretoBefore - paretoAfter).toBeCloseTo(hours, 0);
  // the overview: two stops fewer and their hours less (stops going on grow while the test runs; new ones
  // could appear)
  const after = await apiGet<Episodes>(stops, token);
  const known = new Set(before.episodes.map(keyOf));
  const appeared = after.episodes.filter((e) => e.status === "none" && !known.has(keyOf(e)));
  const overviewAfter = (await apiGet<{ downtime: { unexplained: { episodes: Summary } } }>(overview, token)).downtime
    .unexplained.episodes;
  const elapsed = (Date.now() - started) / 1000;
  expect(overviewAfter.unexplained.count).toBe(overviewBefore.unexplained.count - 2 + appeared.length);
  const drop = overviewBefore.unexplained.duration_s - overviewAfter.unexplained.duration_s;
  const slack = elapsed * going + appeared.reduce((sum, e) => sum + e.duration_s, 0) + 2;
  expect(drop).toBeLessThanOrEqual(hours + 2);
  expect(drop).toBeGreaterThanOrEqual(hours - slack);
});

test("the page works with the keyboard: choose, open the reasons, Escape gives the focus back", async ({ browser }) => {
  const token = await apiToken(USERS.master);
  const site = (await apiGet<{ sites: { id: number }[] }>("/auth/me", token)).sites[0].id;
  const group = (await apiGet<Reason[]>(`/reasons?site_id=${site}`, token)).find((g) => g.children?.length);
  if (!group) throw new Error("no reasons on the site");
  const page = await signedIn(browser, USERS.master);
  await page.goto("/downtime?period=7d");
  await page.getByLabel("Только без причины").uncheck(); // every stop: the list is never empty
  const box = page.getByTestId("episode").first().getByRole("checkbox");
  await box.focus();
  await page.keyboard.press("Space");
  await expect(box).toBeChecked();
  const action = page.getByRole("button", { name: "Указать причину" });
  await action.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("[data-choice]").first()).toBeFocused(); // the first group has the focus
  await dialog.getByRole("button", { name: group.name }).focus();
  await page.keyboard.press("Enter"); // into the group
  await expect(dialog.getByRole("button", { name: "Назад" })).toBeVisible();
  await expect(dialog.locator("[data-choice]").first()).toBeFocused(); // its first reason
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(action).toBeFocused();
  await expect(box).toBeChecked(); // nothing was saved, the choice stays
});

test("on a phone: cards to tap, the action bar at the bottom, the dialog fits the screen", async ({ browser }) => {
  const page = await signedIn(browser, USERS.master, undefined, {
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  await page.goto("/downtime?period=7d");
  await page.getByLabel("Только без причины").uncheck();
  await expect(page.getByTestId("downtime-cards")).toBeVisible();
  await expect(page.getByTestId("downtime-table")).toHaveCount(0);
  await page.getByTestId("episode").first().tap();
  const bar = page.getByTestId("action-bar");
  await expect(bar).toContainText("Выбрано: 1");
  const place = await bar.boundingBox();
  expect(place && Math.round(place.y + place.height)).toBe(844); // at the bottom of the screen
  await bar.getByRole("button", { name: "Указать причину" }).tap();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator("[data-choice]").first()).toBeVisible();
  const sizes = await dialog
    .locator("[data-choice], button")
    .evaluateAll((all) => all.map((b) => b.getBoundingClientRect().height));
  for (const height of sizes) expect(height).toBeGreaterThanOrEqual(44); // targets for a finger
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("the operator has no page «Простои»", async ({ browser }) => {
  const page = await signedIn(browser, USERS.operator);
  const token = await apiToken(USERS.operator);
  const me = await apiGet<{ menu: { downtime: boolean } }>("/auth/me", token);
  expect(me.menu.downtime).toBe(false);
  await page.goto("/downtime");
  await expect(page.getByTestId("episode")).toHaveCount(0);
});
