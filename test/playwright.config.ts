import { defineConfig, devices } from "@playwright/test";

// BASE: the site to test (a deploy, or wrangler dev).
export default defineConfig({
  testDir: "e2e",
  timeout: 180_000,
  expect: { timeout: 60_000 },
  retries: process.env.CI ? 1 : 0,
  workers: 2,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: { baseURL: process.env.BASE || "http://127.0.0.1:8787", trace: "retain-on-failure", screenshot: "only-on-failure" },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1400, height: 900 } } },
    { name: "phone", use: { ...devices["Pixel 7"] } },
    // Safari's engine (WebKit): its shared memory and threads are what the
    // engine needs most, and iPhones have no other.
    { name: "safari", use: { ...devices["Desktop Safari"], viewport: { width: 1400, height: 900 } } },
    { name: "iphone", use: { ...devices["iPhone 15"] } },
  ],
});
