import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.PORT ?? 4173);
const baseURL = `http://localhost:${PORT}`;
const executablePath = process.env.CHROMIUM_PATH || undefined;
// PW_CHANNEL picks an installed browser: "chrome" (Google Chrome, the Linux CI job) or "msedge" (Microsoft Edge, the
// Windows CI job). Unset, Playwright's own Chromium, whose stock build 1243 crashes its browser process when a page
// reads a FileSystemFileHandle back from IndexedDB, which every session-restore test does.
const channel = process.env.PW_CHANNEL || undefined;

export default defineConfig({
  testDir: "e2e",
  timeout: 90_000,
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL,
    trace: "off",
    viewport: { width: 1400, height: 850 },
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], channel, viewport: { width: 1400, height: 850 }, launchOptions: { executablePath } },
    },
  ],
  webServer: {
    command: `pnpm exec vite build && pnpm exec vite preview --port ${PORT} --strictPort`,
    url: baseURL,
    reuseExistingServer: !process.env.CI && !process.env.PORT,
    timeout: 300_000,
  },
});
