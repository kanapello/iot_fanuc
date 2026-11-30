import { expect, test } from "@playwright/test";
import { ADMIN, apiToken, BASE_URL, signedIn, USERS } from "./helpers";

// "Состояние системы" on the service page (ADR 0015): the service and the superadmin see collectors of every
// customer, the worker and backups; nobody of the customers sees the block, nor gets the data from the API.
const heading = "Состояние системы";

for (const [who, login, password] of [
  ["service", USERS.service, undefined],
  ["superadmin", ADMIN.login, ADMIN.password],
] as const) {
  test(`the ${who} sees the state of the system`, async ({ browser }) => {
    const page = await signedIn(browser, login, password);
    await page.goto("/service");
    const block = page.getByRole("region", { name: heading });
    await expect(block).toBeVisible();
    await expect(block.getByText("Такт воркера")).toBeVisible();
    await expect(block.getByText("Задержка приёма")).toBeVisible();
    await expect(block.getByText("Последний бэкап")).toBeVisible();
    // the simulators of the dev stack report every few seconds: on line, with their version
    await expect(block.locator("tr[data-collector]").first()).toContainText("на связи");
  });
}

for (const login of [USERS.admin, USERS.engineer, USERS.master]) {
  test(`${login} does not see the state of the system`, async ({ browser }) => {
    const page = await signedIn(browser, login);
    await page.goto("/service");
    await expect(page.getByRole("heading", { name: "Архив геометрии" })).toBeVisible();
    await expect(page.getByRole("heading", { name: heading })).toHaveCount(0);
    const response = await fetch(`${BASE_URL}/api/v1/system/state`, {
      headers: { Authorization: `Bearer ${await apiToken(login)}` },
    });
    expect(response.status).toBe(403);
  });
}
