import { expect, type Page, test } from "@playwright/test";
import { BASE_URL, KIOSK, signedIn, USERS } from "./helpers";

// Every block says what is going on: a skeleton while loading, an error with «Повторить» that loads the data
// again, "данные устарели" when updates stop coming; kiosks download only their own code.

/** Fails the matching API requests while ``failing.on`` is true (Playwright route interception). */
async function breakable(page: Page, url: RegExp): Promise<{ on: boolean }> {
  const failing = { on: true };
  await page.route(url, (route) =>
    failing.on
      ? route.fulfill({ status: 500, contentType: "application/json", body: '{"detail":"broken"}' })
      : route.continue(),
  );
  return failing;
}

test("the overview: an error of the API is said with «Повторить», which brings the data", async ({ browser }) => {
  const page = await signedIn(browser, USERS.admin);
  const failing = await breakable(page, /\/api\/v1\/overview/);
  await page.goto("/");
  const error = page.getByTestId("error");
  await expect(error).toContainText("Не удалось загрузить данные");
  await expect(error).toContainText("Сервер ответил ошибкой 500");
  await expect(page.getByTestId("kpi-utilization")).toHaveCount(0);

  failing.on = false;
  await error.getByRole("button", { name: "Повторить" }).click();
  await expect(page.getByTestId("kpi-utilization")).toBeVisible();
  await expect(page.getByTestId("error")).toHaveCount(0);
});

test("the TV: no machines from the API — a large error with «Повторить», then the tiles", async ({ page }) => {
  const failing = await breakable(page, /\/api\/v1\/machines$/);
  await page.goto(`/?token=${KIOSK.area}`);
  const error = page.getByTestId("error");
  await expect(error).toBeVisible();
  failing.on = false;
  await error.getByRole("button", { name: "Повторить" }).click();
  await expect(page.getByTestId("tile").first()).toBeVisible();
});

test("production: one block fails, the others show their data; «Повторить» fixes it", async ({ browser }) => {
  const page = await signedIn(browser, USERS.admin);
  const failing = await breakable(page, /\/api\/v1\/reports\/pareto/);
  await page.goto("/analytics");
  await page.getByRole("button", { name: "Сегодня" }).click();
  const pareto = page.locator("section", { has: page.getByRole("heading", { name: "Парето простоев" }) });
  await expect(pareto.getByTestId("error")).toBeVisible();
  // the OEE of the same page is there
  const oee = page.locator("section", { has: page.getByRole("heading", { name: "OEE по станкам" }) }).first();
  await expect(oee.locator("canvas").first()).toBeVisible();
  failing.on = false;
  await pareto.getByRole("button", { name: "Повторить" }).click();
  await expect(pareto.getByTestId("error")).toHaveCount(0);
  await expect(pareto.locator("canvas, [data-testid=empty]").first()).toBeVisible();
});

test("a slow answer shows the skeleton of the page, not «Загрузка…»", async ({ browser }) => {
  const page = await signedIn(browser, USERS.admin);
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/\/api\/v1\/overview/, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto("/");
  await expect(page.getByTestId("skeleton").first()).toBeVisible();
  await expect(page.locator("p", { hasText: "Загрузка…" })).toHaveCount(0); // the old bare text
  release();
  await expect(page.getByTestId("kpi-utilization")).toBeVisible();
});

test("updates that stop coming are marked: «данные устарели»", async ({ browser }) => {
  const page = await signedIn(browser, USERS.admin);
  await page.clock.install();
  await page.goto("/");
  await expect(page.getByTestId("kpi-utilization")).toBeVisible();
  await expect(page.getByTestId("stale")).toHaveCount(0);
  // the overview refreshes every minute: the refreshes fail for more than two of them
  await breakable(page, /\/api\/v1\/overview/);
  await page.clock.fastForward("02:30");
  // beside "обновлено 15:14" of the period: the mark says only that the data is stale
  await expect(page.getByTestId("stale")).toHaveText("данные устарели");
  await expect(page.getByTestId("period-label")).toContainText("обновлено");
  await expect(page.getByTestId("kpi-utilization")).toBeVisible(); // the last data stays on the screen
});

test("kiosks download their own code: no charts, analytics or administration", async ({ page }) => {
  const scripts: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/assets/") && path.endsWith(".js")) scripts.push(path);
  });
  await page.goto(`/?token=${KIOSK.machine}`);
  await expect(page.getByTestId("state-duration")).toBeVisible();
  await page.goto(`/?token=${KIOSK.area}`);
  await expect(page.getByTestId("tile").first()).toBeVisible();
  expect(scripts.some((s) => /\/OperatorPage-/.test(s))).toBe(true);
  expect(scripts.some((s) => /\/DashboardPage-/.test(s))).toBe(true);
  for (const foreign of ["Chart-", "AnalyticsPage-", "AdminPage-", "RepairsPage-", "OverviewPage-", "Shell-"])
    expect(
      scripts.filter((s) => s.includes(`/${foreign}`)),
      foreign,
    ).toEqual([]);
});

test("static files come compressed", async ({ page }) => {
  await page.goto("/login");
  const script = await page.locator("script[type=module]").first().getAttribute("src");
  if (!script) throw new Error("no script");
  const response = await page.request.get(new URL(script, BASE_URL).toString(), {
    headers: { "Accept-Encoding": "gzip" },
  });
  expect(response.headers()["content-encoding"]).toBe("gzip");
});
