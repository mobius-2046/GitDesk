import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Integration tests spawn real git processes and several test files run in
    // parallel; on Windows a single test can exceed vitest's 5s default.
    testTimeout: 20000,
  },
});
