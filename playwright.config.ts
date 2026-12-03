import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  testMatch: "browser-beta.spec.ts",
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  outputDir: "../beta-qa/browser-results",
  reporter: [["list"], ["json", { outputFile: "../beta-qa/browser-results/report.json" }]],
  use: {
    baseURL: "http://localhost:3017",
    browserName: "chromium",
    channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    serviceWorkers: "block",
  },
  webServer: {
    command: "npm run dev -- --hostname localhost --port 3017",
    url: "http://localhost:3017/login",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: {
      NEXT_PUBLIC_SUPABASE_URL: " ",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: " ",
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
      ENFOCA_INTERNAL_ACCESS_MODE: "open",
      ENFOCA_SITE_URL: "http://localhost:3017",
      NEXT_TELEMETRY_DISABLED: "1",
    },
  },
});
