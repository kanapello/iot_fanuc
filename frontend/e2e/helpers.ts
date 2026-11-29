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
