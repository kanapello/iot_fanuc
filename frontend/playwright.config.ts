import { defineConfig, devices } from "@playwright/test";

// End-to-end tests of the interface against a running stack: `make e2e` starts one with 2 hours of
// simulated history (deploy/docker-compose.e2e.yml) and points E2E_BASE_URL at it.
const chromium = process.env.PW_CHROMIUM_PATH; // a browser already on the machine instead of a download

export default defineConfig({
  testDir: "e2e",
  globalSetup: "./e2e/global-setup.ts",
  fullyParallel: true,
  workers: process.env.CI ? 2 : 4,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : [["list"]],
  outputDir: "test-results",
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:8090",
    locale: "ru-RU",
    timezoneId: "Europe/Moscow",
    // on a failure: the screenshot and the trace (artifacts of the CI job)
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    launchOptions: chromium ? { executablePath: chromium } : {},
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } }],
});
