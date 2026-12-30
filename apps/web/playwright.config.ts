import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.PORT ?? 4173);
const baseURL = `http://localhost:${PORT}`;
const executablePath = process.env.CHROMIUM_PATH || undefined;
// Full Chromium by default, not Playwright's headless shell: the shell's browser process crashes when a page reloads
// with a FileSystemFileHandle stored in IndexedDB, which every session-restore test does. PW_CHANNEL=msedge runs the
// suite in the installed Microsoft Edge (Windows CI).
const channel = process.env.PW_CHANNEL || "chromium";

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
