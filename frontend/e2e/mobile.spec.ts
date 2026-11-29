import { expect, test } from "@playwright/test";
import { signedIn, USERS } from "./helpers";

test("at 390 px the menu is behind the button and the overview does not scroll sideways", async ({ browser }) => {
  const page = await signedIn(browser, USERS.admin, undefined, {
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Станки сейчас" })).toBeVisible();

  // the menu column is hidden; the button opens it as a drawer
  await expect(page.locator("aside nav").first()).toBeHidden();
  await page.getByRole("button", { name: "Меню" }).click();
  const drawer = page.locator(".fixed aside");
  await expect(drawer.getByRole("link", { name: "Производство" })).toBeVisible();
  await drawer.getByRole("link", { name: "Станки" }).click();
  await expect(page).toHaveURL(/\/machines$/);
  await expect(drawer).toHaveCount(0); // closes on navigation

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Загрузка ниже обычной" })).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});
