import { expect, test } from "@playwright/test";
import { signInWithForm, USERS } from "./helpers";

test("an expired session on a link with parameters comes back to the same address after signing in", async ({
  page,
}) => {
  // a link from a Telegram notification: a machine and the start of its alarm
  const at = new Date(Date.now() - 3_600_000).toISOString();
  const link = `/alarms?machine=2&at=${encodeURIComponent(at)}`;
  await page.goto("/login");
  await page.evaluate(() => localStorage.setItem("mm_token", "expired-or-revoked-token"));

  await page.goto(link);
  await expect(page).toHaveURL(/\/login\?next=/);
  const next = new URL(page.url()).searchParams.get("next");
  expect(next).toBe(link);

  await signInWithForm(page, USERS.master);
  await expect(page).toHaveURL((url) => url.pathname + url.search === link);
  await expect(page.getByRole("link", { name: "Аварии" })).toBeVisible();
});
