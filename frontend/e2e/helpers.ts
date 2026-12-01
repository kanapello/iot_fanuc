import { type Browser, expect, type Page } from "@playwright/test";

export const BASE_URL = process.env.E2E_BASE_URL ?? "http://localhost:8090";
export const DEMO_PASSWORD = process.env.MM_DEMO_PASSWORD ?? "demo";
export const ADMIN = {
  login: process.env.MM_ADMIN_USERNAME ?? "admin",
  password: process.env.MM_ADMIN_PASSWORD ?? "admin",
};

/** Demo accounts of the dev stack (README, MM_DEMO_DATA=true). */
export const USERS = {
  admin: "demo-admin",
  engineer: "demo-engineer",
  master: "demo-master",
  operator: "demo-operator",
  service: "demo-service",
} as const;

/** Demo kiosk tokens: the operator screen of "Фрезерный 02" and the TV of the milling area of site 1. */
export const KIOSK = { machine: "dev_demo-kiosk-sim02", machineId: 2, area: "dev_demo-display-area1", areaId: 1 };

export async function apiToken(login: string, password = DEMO_PASSWORD): Promise<string> {
  const response = await fetch(`${BASE_URL}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: login, password }),
  });
  if (!response.ok) throw new Error(`login ${login}: ${response.status}`);
  return ((await response.json()) as { token: string }).token;
}

export async function apiGet<T>(path: string, token: string): Promise<T> {
  const response = await fetch(`${BASE_URL}/api/v1${path}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!response.ok) throw new Error(`GET ${path}: ${response.status}`);
  return (await response.json()) as T;
}

/** A page signed in as ``login`` (the token goes into localStorage before the first script runs). */
export async function signedIn(browser: Browser, login: string, password = DEMO_PASSWORD, options = {}): Promise<Page> {
  const token = await apiToken(login, password);
  const context = await browser.newContext(options);
  await context.addInitScript((value) => {
    if (!localStorage.getItem("mm_token")) localStorage.setItem("mm_token", value);
  }, token);
  return context.newPage();
}

export async function signInWithForm(page: Page, login: string, password = DEMO_PASSWORD): Promise<void> {
  await page.getByLabel("Логин").fill(login);
  await page.getByLabel("Пароль").fill(password);
  await page.getByRole("button", { name: "Войти" }).click();
}

/** The left menu of the application frame (desktop width). */
export const menu = (page: Page) => page.locator("aside nav").first();

export async function menuItems(page: Page): Promise<string[]> {
  await expect(menu(page).getByRole("link").first()).toBeVisible();
  return (await menu(page).getByRole("link").allInnerTexts()).map((text) => text.trim());
}

/** A stop without a reason (live state over the WebSocket) and reasons that this machine used in 7 days. */
export async function stoppedMachine(page: Page): Promise<void> {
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
