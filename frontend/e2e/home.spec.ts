import { expect, test } from "@playwright/test";
import { ADMIN, KIOSK, menu, signedIn, USERS } from "./helpers";

// Where "/" leads (Home in main.tsx): roles with analytics get the overview inside the frame,
// the operator the TV dashboard without the menu.
const HOME = [
  { login: USERS.master, path: /\/$/, frame: true },
  { login: USERS.engineer, path: /\/$/, frame: true },
  { login: USERS.admin, path: /\/$/, frame: true },
  { login: USERS.service, path: /\/$/, frame: true },
  { login: USERS.operator, path: /\/dashboard$/, frame: false },
];

for (const { login, path, frame } of HOME) {
  test(`"/" for ${login}`, async ({ browser }) => {
    const page = await signedIn(browser, login);
    await page.goto("/");
    await expect(page).toHaveURL(path);
    if (frame) await expect(page.getByText("Загрузка", { exact: true }).first()).toBeVisible();
    await expect(menu(page)).toHaveCount(frame ? 1 : 0);
  });
}

test(`"/" for the superadmin`, async ({ browser }) => {
  const page = await signedIn(browser, ADMIN.login, ADMIN.password);
  await page.goto("/");
  await expect(page).toHaveURL(/\/$/);
  await expect(menu(page)).toHaveCount(1);
});

test("a kiosk link opens the operator screen without the menu and drops the token", async ({ page }) => {
  await page.goto(`/?token=${KIOSK.machine}`);
  await expect(page).toHaveURL(new RegExp(`/operator/${KIOSK.machineId}$`));
  expect(page.url()).not.toContain("token=");
  await expect(menu(page)).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("mm_token"))).toBe(KIOSK.machine);
});

test("a TV link opens the dashboard of its area without the menu and drops the token", async ({ page }) => {
  await page.goto(`/?token=${KIOSK.area}`);
  await expect(page).toHaveURL(new RegExp(`/dashboard/${KIOSK.areaId}$`));
  expect(page.url()).not.toContain("token=");
  await expect(menu(page)).toHaveCount(0);
  await expect(page.getByText("Фрезерный 01")).toBeVisible();
});
