import { expect, test } from "@playwright/test";
import { apiGet, apiToken, signInWithForm, USERS } from "./helpers";

/** The passport code of «Фрезерный 01», as the overview hands it out. */
async function passportCode(): Promise<string> {
  const token = await apiToken(USERS.admin);
  const overview = await apiGet<{ machines: { name: string; passport_code: string }[] }>(
    "/overview?period=today&site_id=1",
    token,
  );
  const machine = overview.machines.find((m) => m.name === "Фрезерный 01");
  if (!machine) throw new Error("no machine «Фрезерный 01» on site 1");
  return machine.passport_code;
}

test("/m/<code> without a session asks to sign in and comes back to the machine", async ({ page }) => {
  const code = await passportCode();
  await page.goto(`/m/${code}`);
  await expect(page).toHaveURL(new RegExp(`/login\\?next=%2Fm%2F${code}$`));
  await signInWithForm(page, USERS.master); // the master of the milling area of site 1
  await expect(page).toHaveURL(new RegExp(`/m/${code}$`));
  await expect(page.getByRole("heading", { name: "Фрезерный 01" })).toBeVisible();
  await expect(page.getByText("Площадка 1")).toBeVisible();
});

test("/m/<code> with a session: the service is sent to the machine card", async ({ page }) => {
  const code = await passportCode();
  await page.goto("/login");
  await signInWithForm(page, USERS.service);
  await expect(page).toHaveURL(/\/$/);
  await page.goto(`/m/${code}`);
  await expect(page).toHaveURL(/\/machines\/\d+$/);
});

test("/m/<code> with a wrong code says there is no access", async ({ page }) => {
  await page.goto("/login");
  await signInWithForm(page, USERS.master);
  await expect(page).toHaveURL(/\/$/);
  await page.goto("/m/ZZZZZZZZ");
  await expect(page.getByText("Нет доступа к этому разделу")).toBeVisible();
});
