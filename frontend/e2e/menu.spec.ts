import { expect, test } from "@playwright/test";
import { ADMIN, menuItems, signedIn, USERS } from "./helpers";

// The menu by role (flags of /auth/me): "Сервис" only for the service; "Админка" where references,
// structure or users may be opened.
const MENU: Record<string, string[]> = {
  [USERS.master]: ["Обзор", "Станки", "Производство", "Простои", "Аварии", "Ремонт и ТО", "Админка"],
  [USERS.engineer]: ["Обзор", "Станки", "Производство", "Простои", "Аварии", "Ремонт и ТО", "Админка"],
  [USERS.admin]: ["Обзор", "Станки", "Производство", "Простои", "Аварии", "Ремонт и ТО", "Админка"],
  [USERS.service]: ["Обзор", "Станки", "Производство", "Простои", "Аварии", "Ремонт и ТО", "Сервис"],
};

for (const [login, expected] of Object.entries(MENU)) {
  test(`menu of ${login}`, async ({ browser }) => {
    const page = await signedIn(browser, login);
    await page.goto("/");
    expect(await menuItems(page)).toEqual(expected);
  });
}

test("menu of the superadmin", async ({ browser }) => {
  const page = await signedIn(browser, ADMIN.login, ADMIN.password);
  await page.goto("/");
  expect(await menuItems(page)).toEqual([
    "Обзор",
    "Станки",
    "Производство",
    "Простои",
    "Аварии",
    "Ремонт и ТО",
    "Сервис",
    "Админка",
  ]);
});
