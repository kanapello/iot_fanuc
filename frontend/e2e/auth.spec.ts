import { expect, test } from "@playwright/test";
import { menu, signInWithForm, USERS } from "./helpers";

test("sign in with the form and sign out", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/login/);
  await signInWithForm(page, USERS.master);
  await expect(page).toHaveURL(/\/$/);
  await expect(menu(page).getByRole("link", { name: "Обзор" })).toBeVisible();

  await page.getByRole("button", { name: "Выйти" }).click();
  await expect(page).toHaveURL(/\/login/);
  expect(await page.evaluate(() => localStorage.getItem("mm_token"))).toBeNull();
  await page.goto("/analytics");
  await expect(page).toHaveURL(/\/login/); // signed out: the frame is not reachable
});

test("a wrong password shows a message and does not sign in", async ({ page }) => {
  await page.goto("/login");
  await signInWithForm(page, USERS.master, "not-the-password");
  await expect(page.getByText("Неверный логин или пароль")).toBeVisible();
  await expect(page).toHaveURL(/\/login/);
  expect(await page.evaluate(() => localStorage.getItem("mm_token"))).toBeNull();
});
