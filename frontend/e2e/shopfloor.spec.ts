import { expect, type Locator, type Page, test } from "@playwright/test";
import { KIOSK, signedIn, USERS } from "./helpers";

// Shop-floor readability: text on the colours of states reaches the WCAG minimum, durations read by meaning,
// the TV fits on one screen, the operator's reason buttons are neutral and the frequent ones come first.

/** WCAG contrast of the text of every element that paints its own background (the element and its inside). */
async function contrasts(scope: Locator): Promise<{ text: string; ratio: number }[]> {
  return scope.evaluateAll((roots) => {
    const rgb = (css: string) => (css.match(/\d+(\.\d+)?/g) ?? []).slice(0, 4).map(Number);
    const channel = (v: number) => {
      const c = v / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    const luminance = ([r, g, b]: number[]) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    const result: { text: string; ratio: number }[] = [];
    for (const root of roots)
      for (const element of [root, ...root.querySelectorAll("*")]) {
        const style = getComputedStyle(element);
        const background = rgb(style.backgroundColor);
        if (background.length === 4 && background[3] === 0) continue; // transparent: the parent's colour
        if (!element.textContent?.trim()) continue;
        const [a, b] = [luminance(rgb(style.color)), luminance(background)].sort((x, y) => y - x);
        result.push({ text: element.textContent.trim().slice(0, 40), ratio: (a + 0.05) / (b + 0.05) });
      }
    return result;
  });
}

async function expectReadable(scope: Locator): Promise<void> {
  const found = await contrasts(scope);
  expect(found.length).toBeGreaterThan(0);
  for (const { text, ratio } of found) expect(ratio, `«${text}»`).toBeGreaterThanOrEqual(4.5);
}

const DURATION = /^(в работе|в ожидании|в простое|в аварии|в наладке|без связи)\s\d+\s(с|мин|ч|д)(\s\d+\s(с|мин|ч))?$/;

test("the TV: readable tiles, the duration by meaning, one screen", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const page = await context.newPage();
  await page.goto(`/?token=${KIOSK.area}`);
  const tiles = page.getByTestId("tile");
  await expect(tiles.first()).toBeVisible();
  expect(await tiles.count()).toBeGreaterThanOrEqual(2);
  await expectReadable(tiles);
  for (const duration of await page.getByTestId("state-duration").allInnerTexts())
    expect(duration.replaceAll(" ", " ")).toMatch(DURATION);
  // parts against the plan: "279 · план 275" and a signed difference, where the shift has a plan
  for (const parts of await tiles.getByTestId("parts").allInnerTexts())
    expect(parts.replaceAll(" ", " ")).toMatch(/^[\d ]+ · план [\d ]+\s*([+−]\d[\d ]*|0)$/);
  // nobody scrolls a TV
  expect(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight)).toBe(true);
  await context.close();
});

test("the overview: machine buttons of «Станки сейчас» are readable", async ({ browser }) => {
  const page = await signedIn(browser, USERS.admin);
  await page.goto("/");
  const live = page.locator("section", { has: page.getByRole("heading", { name: "Станки сейчас" }) });
  await expect(live.getByRole("button").first()).toBeVisible();
  await expectReadable(live.getByRole("button"));
});

test("the operator: the state block is readable and its duration reads by meaning", async ({ page }) => {
  await page.goto(`/?token=${KIOSK.machine}`);
  const duration = page.getByTestId("state-duration");
  await expect(duration).toBeVisible();
  expect((await duration.innerText()).replaceAll(" ", " ")).toMatch(DURATION);
  await expectReadable(page.locator("section").filter({ has: duration }));
});

/** A stop without a reason (live state over the WebSocket) and reasons that this machine used in 7 days. */
async function stoppedMachine(page: Page): Promise<void> {
  await page.routeWebSocket(/\/ws\/live/, (ws) => {
    const since = new Date(Date.now() - 6 * 60_000).toISOString();
    ws.send(
      JSON.stringify({
        type: "snapshot",
        machines: [
          {
            machine_id: KIOSK.machineId,
            code: "sim02",
            name: "Фрезерный 02",
            org_id: 1,
            site_id: 1,
            site_name: "",
            area_id: KIOSK.areaId,
            area_name: "",
            state: "STOP",
            since,
            downtime_since: since,
            reason: null,
            setup_active: false,
            program: "O1234",
            mode: "MEM",
            spindle_load: null,
            part_count: 10,
            last_ts: since,
            shift: null,
            last_cycle: null,
          },
        ],
      }),
    );
  }); // fmt: skip
  const reason = (id: number, parent: number | null, name: string, color: string, uses: number) => ({
    id,
    parent_id: parent,
    code: `R${id}`,
    name,
    category: "unplanned",
    color,
    uses,
  }); // fmt: skip
  await page.route(/\/api\/v1\/reasons/, (route) =>
    route.fulfill({
      json: [
        {
          ...reason(1, null, "Организационные", "#f59e0b", 1),
          children: [reason(10, 1, "Нет заготовок", "#f59e0b", 1), reason(11, 1, "Нет оператора", "#fb923c", 0)],
        },
        {
          ...reason(2, null, "Технические", "#ef4444", 7),
          children: [reason(20, 2, "Поломка станка", "#ef4444", 2), reason(21, 2, "Замена инструмента", "#f87171", 5)],
        },
        { ...reason(3, null, "Плановые", "#3b82f6", 0), children: [reason(30, 3, "Переналадка", "#3b82f6", 0)] },
      ],
    }),
  ); // fmt: skip
}

test("the operator: neutral reason buttons, the frequent reasons of the machine first", async ({ page }) => {
  await stoppedMachine(page);
  await page.goto(`/?token=${KIOSK.machine}`);
  await expect(page.getByRole("heading", { name: "Укажите причину простоя" })).toBeVisible();

  // one tap: the reasons used in 7 days, the most used first; then the groups, the most used first
  const frequent = page.getByTestId("frequent-reasons").getByRole("button");
  await expect(frequent).toHaveText(["Замена инструмента", "Поломка станка", "Нет заготовок"]);
  const groups = page.locator("[data-reason-group]");
  await expect(groups).toHaveText([/Технические/, /Организационные/, /Плановые/]);

  // neutral: one colour for every reason, whatever the reference says; large text, big targets
  const buttons = page
    .getByRole("button")
    .filter({ hasText: /Замена|Поломка|Нет заготовок|Технические|Организационные|Плановые/ });
  const looks = await buttons.evaluateAll((all) =>
    all.map((b) => ({
      background: getComputedStyle(b).backgroundColor,
      size: parseFloat(getComputedStyle(b).fontSize),
      height: b.getBoundingClientRect().height,
    })),
  ); // fmt: skip
  expect(new Set(looks.map((l) => l.background)).size).toBe(1);
  for (const look of looks) {
    expect(look.size).toBeGreaterThanOrEqual(24);
    expect(look.height).toBeGreaterThanOrEqual(64);
  }
  await expectReadable(buttons);

  // inside a group: the most used first
  await groups.filter({ hasText: "Технические" }).click();
  await expect(page.getByRole("button").filter({ hasText: /Замена инструмента|Поломка станка/ })).toHaveText([
    "Замена инструмента",
    "Поломка станка",
  ]);
});
