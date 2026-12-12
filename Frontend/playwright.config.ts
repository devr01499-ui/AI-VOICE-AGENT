import { defineConfig, devices } from '@playwright/test';

/**
 * The browser tests never talk to a real backend. The app's API address is a reserved name that can
 * never resolve (RFC 2606 ".invalid"), so a request a spec forgot to stub fails locally instead of
 * reaching production (seen in the production log 2026-12-12: a test's live-transcript WebSocket
 * and requests from http://localhost:5173). The tests run their own dev server on a dedicated port,
 * so a developer's own dev server (which talks to the real backend) is never reused.
 */
export const E2E_API_BASE = 'https://api.e2e.invalid';
const E2E_PORT = Number(process.env.PW_PORT) || 5199;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  // Locally the default (half the CPU cores) starts more browsers than a 6–8 GB machine can hold next
  // to the Vite dev server; under memory pressure the dev server resets connections and tests flake.
  // Two workers is stable; override with PW_WORKERS=<n> on bigger machines.
  workers: process.env.CI ? 1 : Number(process.env.PW_WORKERS) || 2,
  reporter: 'list',
  use: {
    baseURL: process.env.PLAYWRIGHT_TEST_BASE_URL || `http://localhost:${E2E_PORT}`,
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: `npm run dev -- --port ${E2E_PORT} --strictPort`,
    url: `http://localhost:${E2E_PORT}`,
    reuseExistingServer: !process.env.CI,
    // Real environment variables win over Frontend/.env in Vite.
    env: {
      VITE_API_BASE_URL: E2E_API_BASE,
      VITE_API_URL: E2E_API_BASE,
      VITE_BACKEND_URL: E2E_API_BASE,
      VITE_WS_URL: E2E_API_BASE.replace(/^http/, 'ws'),
    },
    timeout: 120 * 1000,
  },
});
