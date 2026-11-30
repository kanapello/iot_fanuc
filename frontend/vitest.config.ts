import { defineConfig } from "vitest/config";

// Unit tests of the shared modules (src/**/*.test.ts); the interface is tested by Playwright (e2e/).
export default defineConfig({
  test: { include: ["src/**/*.test.ts"], environment: "node" },
});
