import { defineConfig, devices } from '@playwright/test';

const PORT = process.env.PORT || '7862';
const BASE = `http://127.0.0.1:${PORT}`;

// Scoped to smoke/ so Playwright never scans the app's vitest suites.
export default defineConfig({
  testDir: '.',
  testMatch: '**/*.smoke.mjs',
  // t/2177 S3-4, WARN-FIRST (TL p/10#1380, DevOps & Release p/26#15): the topic-pages spec runs only in its own non-blocking step, which sets SMOKE_TOPIC_PAGES=1.
  testIgnore: process.env.SMOKE_TOPIC_PAGES ? [] : ['**/topic-pages.smoke.mjs'],
  timeout: 60_000,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [['list']],
  use: {
    ...devices['Desktop Chrome'],
    headless: true,
    baseURL: BASE,
  },
  // Playwright owns the server lifecycle: it starts serve.mjs, waits for the SPA to answer,
  // and tears it down after the run. serve.mjs runs the server in-process so teardown is clean
  // (no zombie holding the port). Readiness uses GET (200 on `/`), so no wait-on/HEAD 404 trap.
  webServer: {
    command: process.env.SMOKE_TOPIC_PAGES ? 'node serve-topics.mjs' : 'node serve.mjs', // t/2731: the topic-pages step serves two topics (ai-policy, orchard-trade)
    url: BASE,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
