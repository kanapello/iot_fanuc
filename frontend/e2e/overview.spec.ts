import { expect, test } from "@playwright/test";
import { signedIn, USERS } from "./helpers";

test("overview: cards, machines now, the machine panel and «Открыть станок»", async ({ browser }) => {
  const page = await signedIn(browser, USERS.admin);
  await page.goto("/");
  for (const title of ["Загрузка", "OEE", "Производительность", "Доступность"]) {
    const card = page.locator("section", { has: page.getByRole("heading", { name: title, exact: true }) });
    await expect(card).toBeVisible();
    // utilization always has a value; OEE and its parts are "—" while the period so far is all planned
    // breaks (just after midnight the night shift has its break), so either a number or "—" is right
    // Russian notation (shared/format.ts): decimal comma, a no-break space before "%"
    const value = title === "Загрузка" ? /^\d+,\d\u00A0%$/ : /^(\d+,\d\u00A0%|—)$/;
    await expect(card.getByText(value).first()).toBeVisible();
  }
  for (const title of ["Выпуск", "Простои по причинам", "Загрузка ниже обычной", "Циклы медленнее нормы"]) {
    await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
  }

  // machines now: one button per machine of the site, colored by its live state
  const live = page.locator("section", { has: page.getByRole("heading", { name: "Станки сейчас" }) });
  const machines = live.getByRole("button");
  await expect(machines).toHaveCount(3); // site 1 of the demo: Фрезерный 01, 02, Токарный 03
  await expect(live.getByText("3", { exact: true }).first()).toBeVisible();
  await expect(live.getByText("станка", { exact: true })).toBeVisible(); // "3 станка", not "3 станки"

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

test("overview periods switch and 30 days says there is nothing to compare with", async ({ browser }) => {
  const page = await signedIn(browser, USERS.admin);
  await page.goto("/");
  await page.getByRole("button", { name: "30 дней" }).click();
  // the e2e stack has 2 hours of history: no previous 30 days
  await expect(page.getByText("нет данных для сравнения").first()).toBeVisible();
  await page.getByRole("button", { name: "Сегодня" }).click();
  await expect(page.getByText(/\d{2}\.\d{2}\.\d{4}, 00:00/).first()).toBeVisible();
});
