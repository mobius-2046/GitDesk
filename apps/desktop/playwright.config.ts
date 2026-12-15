import { defineConfig } from '@playwright/test';

/**
 * End-to-end tests launch the real Electron app (built `out/`) against throwaway
 * git repositories in the OS temp directory. Each test gets its own profile
 * directory via GITDESK_USER_DATA, so recents and the single-instance lock of a
 * developer's own GitDesk install are never touched.
 */
export default defineConfig({
  testDir: './tests/e2e',
  timeout: 120_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    trace: 'retain-on-failure',
  },
});
