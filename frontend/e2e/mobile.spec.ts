import { expect, test } from "@playwright/test";
import { signedIn, USERS } from "./helpers";

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };

test("at 390 px the menu is behind the button and the overview does not scroll sideways", async ({ browser }) => {
  const page = await signedIn(browser, USERS.admin, undefined, PHONE);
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

test("a phone: four figures as 2×2 tiles, the chart on a tap; periods in one scrolling row; one node select", async ({
  browser,
}) => {
  const page = await signedIn(browser, USERS.admin, undefined, PHONE);
  await page.goto("/");
  const tiles = ["utilization", "oee", "performance", "availability"].map((m) => page.getByTestId(`kpi-${m}`));
  await expect(tiles[0]).toBeVisible();
  const boxes = await Promise.all(tiles.map((tile) => tile.boundingBox()));
  const [a, b, c, d] = boxes.map((box) => box ?? { x: 0, y: 0, width: 0, height: 0 });
  expect(Math.abs(a.y - b.y)).toBeLessThan(2); // two in a row
  expect(Math.abs(c.y - d.y)).toBeLessThan(2);
  expect(c.y).toBeGreaterThan(a.y + a.height - 1); // and two rows
  expect(b.x).toBeGreaterThan(a.x + a.width - 1);
  await expect(page.getByTestId("kpi-chart")).toHaveCount(0); // no chart until asked

  await tiles[1].tap();
  await expect(page.getByTestId("kpi-chart").locator("canvas").first()).toBeVisible();
  await expect(tiles[1]).toHaveAttribute("aria-pressed", "true");
  await tiles[1].tap();
  await expect(page.getByTestId("kpi-chart")).toHaveCount(0);

  // the periods: one row that scrolls sideways, not two lines
  const periods = page.getByTestId("periods");
  const row = await periods.evaluate((e) => ({
    height: e.getBoundingClientRect().height,
    wide: e.scrollWidth > e.clientWidth,
  }));
  expect(row.height).toBeLessThan(56);
  expect(row.wide).toBe(true);

  // site and area: one select at most in the header
  expect(await page.locator("header select:visible").count()).toBeLessThanOrEqual(1);
});
