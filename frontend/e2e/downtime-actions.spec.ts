import { expect, type Page, test } from "@playwright/test";
import { apiGet, apiToken, BASE_URL, KIOSK, signedIn, stoppedMachine, USERS } from "./helpers";

// Reasons where the stops are seen (feat/downtime-actions): the card of a stop tapped on a timeline gives,
// changes and takes off a reason; the overview and the side panel of a machine lead to the page «Простои» on
// what they counted; the operator screen undoes a reason just chosen.

interface Episode {
  machine_id: number;
  machine_name: string;
  start_ts: string;
  end_ts: string | null;
  open: boolean;
  state: string;
  status: "none" | "partial" | "full";
}
interface Reason {
  id: number;
  name: string;
  children?: Reason[];
}

async function site(token: string): Promise<number> {
  return (await apiGet<{ sites: { id: number }[] }>("/auth/me", token)).sites[0].id;
}

interface Listed {
  episodes: (Episode & { duration_s: number })[];
}

/** Take any reason off a stop. */
async function takeOff(token: string, stop: Episode): Promise<void> {
  const span = `machine_id=${stop.machine_id}&from=${encodeURIComponent(stop.start_ts)}&to=${encodeURIComponent(stop.end_ts ?? "")}`;
  const response = await fetch(`${BASE_URL}/api/v1/downtime/annotations?${span}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) throw new Error(`DELETE /downtime/annotations: ${response.status}`);
}

/**
 * A closed stop shorter than the 5 minutes of the page and of the overview, without a reason: what this test
 * changes is never counted by the tests of the page (downtime.spec.ts), which run at the same time.
 */
async function shortStop(token: string, siteId: number): Promise<Episode> {
  const all = await apiGet<Listed>(`/downtime/episodes?period=7d&site_id=${siteId}&min_minutes=0`, token);
  const stop = all.episodes.filter((e) => !e.open && e.state === "STOP" && e.duration_s < 300).at(-1);
  if (!stop) throw new Error("no short closed stop in the history of the stack");
  await takeOff(token, stop);
  return stop;
}

async function reasonPath(token: string, siteId: number): Promise<[Reason, Reason, Reason]> {
  const groups = await apiGet<Reason[]>(`/reasons?site_id=${siteId}`, token);
  const group = groups.find((g) => (g.children?.length ?? 0) >= 2);
  if (!group?.children) throw new Error("no group with two reasons on the site");
  return [group, group.children[0], group.children[1]];
}

async function choose(page: Page, group: string, reason: string): Promise<void> {
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: group }).click();
  await dialog.getByRole("button", { name: reason, exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

test("a stop tapped on the timeline of a machine: its card gives, changes and takes off a reason", async ({
  browser,
}) => {
  const token = await apiToken(USERS.master);
  const siteId = await site(token);
  const stop = await shortStop(token, siteId);
  const [group, first, second] = await reasonPath(token, siteId);

  const page = await signedIn(browser, USERS.master);
  await page.goto("/");
  await page.getByRole("button", { name: "7 дней" }).click();
  await page.getByTestId("machines-now").getByRole("button", { name: stop.machine_name }).click();
  const panel = page.locator("aside").filter({ hasText: "Таймлайн за период" });
  // the first segment of the stop (its IDLE): a button of the timeline, opened from the keyboard
  const segment = panel.locator(`[data-start="${stop.start_ts}"]`);
  await segment.focus();
  await page.keyboard.press("Enter");
  const card = panel.getByTestId("episode-card");
  await expect(card).toContainText("Простой"); // the whole stop, not its IDLE part
  await expect(card.getByTestId("episode-reason")).toHaveText("без причины");

  await card.getByRole("button", { name: "Указать причину" }).click();
  await choose(page, group.name, first.name);
  await expect(card.getByTestId("episode-reason")).toContainText(first.name);
  await expect(card.getByTestId("episode-reason")).toContainText("Мастер участка");

  await card.getByRole("button", { name: "Изменить" }).click();
  await choose(page, group.name, second.name);
  await expect(card.getByTestId("episode-reason")).toContainText(second.name);

  await card.getByRole("button", { name: "Снять" }).click();
  await expect(card.getByTestId("episode-reason")).toHaveText("без причины");
  const after = await apiGet<Episode>(
    `/downtime/episode?machine_id=${stop.machine_id}&at=${encodeURIComponent(stop.start_ts)}`,
    token,
  );
  expect(after.status).toBe("none");

  // Escape closes the card, the panel stays
  await card.getByRole("button", { name: "Указать причину" }).focus();
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
  await expect(panel).toBeVisible();
});

test("the production timeline: a click on a stop opens its card", async ({ browser }) => {
  const token = await apiToken(USERS.master);
  const siteId = await site(token);
  const machines = (await apiGet<{ id: number; site_id: number }[]>("/machines", token)).filter(
    (m) => m.site_id === siteId,
  );
  // a closed stop of today, or of yesterday when the day has just begun (the stack keeps 2 hours of history)
  let found: { button: string; to: string | null; stop: Episode; from: string } | null = null;
  for (const [button, period] of [
    ["Сегодня", "today"],
    ["Вчера", "yesterday"],
  ]) {
    const list = await apiGet<{ from: string; to: string; episodes: Episode[] }>(
      `/downtime/episodes?period=${period}&site_id=${siteId}`,
      token,
    );
    const stop = list.episodes.find((e) => !e.open && e.state === "STOP");
    if (stop) {
      found = { button, to: period === "today" ? null : list.to, stop, from: list.from };
      break;
    }
  }
  if (!found?.stop.end_ts) throw new Error("no closed stop of 5 minutes in the history of the stack");
  const { stop } = found;

  const page = await signedIn(browser, USERS.master);
  await page.goto("/analytics");
  await page.getByRole("button", { name: found.button }).click();
  const timeline = page.locator("section", { has: page.getByRole("heading", { name: "Таймлайн состояний" }) });
  const canvas = timeline.locator("canvas").first();
  await expect(canvas).toBeVisible();
  await page.waitForTimeout(500); // the chart has drawn the intervals of the period
  // where the stop lies on the chart: the time axis between the grid's 110 px on the left and 15 px on the right,
  // a row per machine between 10 px on top and 60 px at the bottom
  const box = await canvas.boundingBox();
  if (!box) throw new Error("no chart");
  const from = Date.parse(found.from);
  const to = found.to ? Date.parse(found.to) : await page.evaluate(() => Date.now());
  const middle = (Date.parse(stop.start_ts) + Date.parse(stop.end_ts as string)) / 2 + 60_000; // in its STOP part
  const x = 110 + ((middle - from) / (to - from)) * (box.width - 125);
  const row = machines.findIndex((m) => m.id === stop.machine_id);
  const y = 10 + ((row + 0.5) * (box.height - 70)) / machines.length;
  await canvas.click({ position: { x, y } });
  const card = timeline.getByTestId("episode-card");
  await expect(card).toBeVisible();
  await expect(card).toContainText("Простой");
  await expect(card.getByRole("button", { name: /Указать причину|Изменить/ })).toBeVisible();
});

test("the overview and the side panel lead to the page «Простои» on what they counted", async ({ browser }) => {
  const token = await apiToken(USERS.master);
  const siteId = await site(token);
  // a stop still missing a reason (read only: the tests of the page give reasons at the same time); a stack used
  // before may have none left — then one is freed
  const missing = await apiGet<Listed>(`/downtime/episodes?period=7d&site_id=${siteId}&unexplained_only=true`, token);
  let stop: Episode | undefined = missing.episodes.find((e) => e.status !== "full");
  if (!stop) {
    const all = await apiGet<Listed>(`/downtime/episodes?period=7d&site_id=${siteId}`, token);
    stop = all.episodes.filter((e) => !e.open).at(-1);
    if (!stop) throw new Error("no stop in the history of the stack");
    await takeOff(token, stop);
  }
  const machine = stop;
  const page = await signedIn(browser, USERS.master);

  // «Без причины» of the overview: the same period, site and area, only without a reason
  await expect(async () => {
    await page.goto("/");
    await page.getByRole("button", { name: "7 дней" }).click();
    const link = page.getByTestId("downtime").getByTestId("review-link");
    await expect(link).toHaveAttribute("href", `/downtime?period=7d&site=${siteId}&missing=1`);
    const counted = Number((await link.innerText()).match(/\d+/)?.[0]);
    await link.click();
    await expect(page).toHaveURL(/\/downtime\?period=7d&site=\d+&missing=1/);
    await expect(page.getByRole("button", { name: "7 дней" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByLabel("Только без причины")).toBeChecked();
    await expect(page.getByTestId("episode").first()).toBeVisible();
    expect(await page.getByTestId("episode").count()).toBe(counted); // the stops counted on the overview
  }).toPass({ timeout: 30_000 });

  // the side panel of a machine: the same with the machine
  await expect(async () => {
    await page.goto("/");
    await page.getByRole("button", { name: "7 дней" }).click();
    await page.getByTestId("machines-now").getByRole("button", { name: machine.machine_name }).click();
    const panel = page.locator("aside").filter({ hasText: "Таймлайн за период" });
    const link = panel.getByTestId("review-link");
    await expect(link).toHaveAttribute("href", new RegExp(`machine=${machine.machine_id}&missing=1$`));
    const counted = Number((await link.innerText()).match(/\d+/)?.[0]);
    await link.click();
    await expect(page.getByLabel("Станок")).toHaveValue(String(machine.machine_id));
    await expect(page.getByTestId("episode").first()).toBeVisible();
    const rows = page.getByTestId("episode");
    expect(await rows.count()).toBe(counted);
    for (const text of await rows.allInnerTexts()) expect(text).toContain(machine.machine_name);
  }).toPass({ timeout: 30_000 });
});

test("the operator screen: «Отменить» takes back the reason just chosen, for 10 seconds", async ({ page }) => {
  await stoppedMachine(page);
  const calls: string[] = [];
  await page.route(/\/api\/v1\/annotations(\/\d+)?$/, (route) => {
    const request = route.request();
    calls.push(`${request.method()} ${new URL(request.url()).pathname}`);
    return request.method() === "POST"
      ? route.fulfill({ status: 201, json: { id: 777 } })
      : route.fulfill({ status: 204, body: "" });
  });
  await page.clock.install();
  await page.goto(`/?token=${KIOSK.machine}`);
  await expect(page.getByRole("heading", { name: "Укажите причину простоя" })).toBeVisible();
  await page.locator("[data-reason-group]").filter({ hasText: "Технические" }).click();
  await page.getByRole("button", { name: "Поломка станка" }).click();

  const undo = page.getByTestId("reason-undo");
  await expect(undo).toContainText("Причина: Поломка станка");
  await expect(page.getByRole("heading", { name: "Укажите причину простоя" })).toHaveCount(0); // not asked again
  const cancel = undo.getByRole("button", { name: "Отменить" });
  expect((await cancel.boundingBox())?.height).toBeGreaterThanOrEqual(64); // for gloves
  await cancel.click();
  await expect(undo).toHaveCount(0);
  await expect(page.getByText("Причина отменена — выберите верную")).toBeVisible();
  expect(calls).toEqual(["POST /api/v1/annotations", "DELETE /api/v1/annotations/777"]);
  await expect(page.getByRole("heading", { name: "Укажите причину простоя" })).toBeVisible(); // asked again

  // chosen again and left: after 10 seconds «Отменить» is gone, nothing is deleted
  await page.locator("[data-reason-group]").filter({ hasText: "Технические" }).click();
  await page.getByRole("button", { name: "Замена инструмента" }).click();
  await expect(undo).toContainText("Причина: Замена инструмента");
  await page.clock.fastForward(9_000);
  await expect(undo).toBeVisible();
  await page.clock.fastForward(1_500);
  await expect(undo).toHaveCount(0);
  expect(calls.filter((call) => call.startsWith("DELETE"))).toHaveLength(1);
});
