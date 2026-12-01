import { expect, test } from "@playwright/test";
import { signedIn, USERS } from "./helpers";

const PROBLEM_ORDER = ["ALARM", "STOP", "OFFLINE", "SETUP", "IDLE", "RUN"];

test("overview: cards, machines now, the machine panel and «Открыть станок»", async ({ browser }) => {
  const page = await signedIn(browser, USERS.admin);
  await page.goto("/");
  for (const title of ["Загрузка", "OEE", "Производительность", "Доступность"]) {
    const card = page.locator("section", { has: page.getByRole("heading", { name: title, exact: true }) });
    await expect(card).toBeVisible();
    // utilization always has a value; OEE and its parts are "—" while the period so far is all planned
    // breaks (just after midnight the night shift has its break), so either a number or "—" is right
    // Russian notation (shared/format.ts): decimal comma, a no-break space before "%"
    const value = title === "Загрузка" ? /^\d+,\d %$/ : /^(\d+,\d %|—)$/;
    await expect(card.getByText(value).first()).toBeVisible();
  }
  for (const title of ["Выпуск", "Загрузка ниже обычной", "Циклы медленнее нормы"]) {
    await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
  }

  // output: numbers, no ring
  const output = page.getByTestId("output");
  await expect(output.getByText("Доля годных")).toBeVisible();
  await expect(output.locator("canvas")).toHaveCount(0);

  // machines now: one button per machine of the site, problems first; counts only of states that have machines
  const live = page.getByTestId("machines-now");
  const machines = live.getByRole("button");
  await expect(machines).toHaveCount(3); // site 1 of the demo: Фрезерный 01, 02, Токарный 03
  await expect(live.getByText(/^3 станка$/)).toBeVisible(); // "3 станка", not "3 станки"
  const states = await machines.evaluateAll((all) => all.map((b) => b.getAttribute("data-state") ?? ""));
  const ranks = states.map((s) => PROBLEM_ORDER.indexOf(s));
  expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
  for (const text of await live.getByTestId("state-counts").locator("span.tabular").allInnerTexts())
    expect(Number(text)).toBeGreaterThan(0);

  // downtime: either nothing, said in one line, or "Без причины" on a row of its own with stops and time
  const downtime = page.getByTestId("downtime");
  if (await downtime.count())
    await expect(downtime.getByTestId("without-reason")).toContainText(/Без причины\s*\d+\s\S+ от \d+\sмин · \d/);
  else await expect(page.getByText("— простоев нет")).toBeVisible();

  // the side panel of a machine
  await machines.filter({ hasText: "Фрезерный 01" }).click();
  const panel = page.locator("aside").filter({ hasText: "Таймлайн за период" });
  await expect(panel.getByRole("heading", { name: "Фрезерный 01" })).toBeVisible();
  for (const label of ["Детали", "Простой", "Аварии", "OEE"])
    await expect(panel.getByText(label).first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);

  // «Открыть станок»: the passport page of the machine, which shows it to an administrator
  await machines.filter({ hasText: "Фрезерный 01" }).click();
  await panel.getByRole("link", { name: "Открыть станок" }).click();
  await expect(page).toHaveURL(/\/m\/[2-9A-HJ-NP-Z]{8}$/);
  await expect(page.getByRole("heading", { name: "Фрезерный 01" })).toBeVisible();
});

test("overview: the period in words with its freshness; periods switch", async ({ browser }) => {
  const page = await signedIn(browser, USERS.admin);
  await page.goto("/");
  await page.getByRole("button", { name: "Сегодня" }).click();
  const label = page.getByTestId("period-label");
  await expect(label).toHaveText(/^Сегодня, 00:00 — сейчас · обновлено \d{2}:\d{2}$/);
  await page.getByRole("button", { name: "Вчера" }).click();
  await expect(label).toHaveText(/^Вчера · обновлено \d{2}:\d{2}$/);
  await page.getByRole("button", { name: "7 дней" }).click();
  await expect(label).toHaveText(/^\d{1,2}(–\d{1,2})? [а-я]+( — \d{1,2} [а-я]+)?( \d{4})? · обновлено \d{2}:\d{2}$/);
  // the e2e stack has 2 hours of history: no previous 30 days
  await page.getByRole("button", { name: "30 дней" }).click();
  await expect(page.getByText("нет данных для сравнения").first()).toBeVisible();
});

test("overview: the chart of a card tells now, the previous period and the usual level on hover", async ({
  browser,
}) => {
  const page = await signedIn(browser, USERS.admin);
  await page.goto("/");
  await page.getByRole("button", { name: "Сегодня" }).click();
  const card = page.getByTestId("kpi-utilization");
  const chart = card.locator("canvas").first();
  await expect(chart).toBeVisible();
  const box = await chart.boundingBox();
  if (!box) throw new Error("no chart");
  // the first hour of today (the plot starts 40 px from the left of the canvas): it has a value of now
  await page.mouse.move(box.x + 48, box.y + box.height / 2);
  await expect(card.getByText("Сейчас", { exact: true })).toBeVisible();
  await expect(card.getByText("Прошлый период", { exact: true })).toBeVisible();
  await expect(card.getByText("Обычно", { exact: true })).toBeVisible();
  // no legend in the corner of the screen: these words are only in the tooltip
  await expect(page.getByText("Прошлый период", { exact: true })).toHaveCount(1);
});

test("overview: lost live data is said once, at the top of the page", async ({ browser }) => {
  const page = await signedIn(browser, USERS.admin);
  await page.routeWebSocket(/\/ws\/live/, (ws) => ws.close({ code: 1011 }));
  await page.goto("/");
  const banner = page.getByTestId("live-lost");
  await expect(banner).toHaveText("Живые данные недоступны — переподключение…");
  const bannerBox = await banner.boundingBox();
  const periodsBox = await page.getByTestId("periods").boundingBox();
  expect(bannerBox && periodsBox && bannerBox.y < periodsBox.y).toBe(true);
  await expect(page.getByTestId("machines-now").getByText("Живые данные")).toHaveCount(0);
});
