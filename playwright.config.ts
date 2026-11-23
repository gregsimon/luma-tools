import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './public/tests/e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: [['html', { open: 'never' }], ['list']],
  use: {
    baseURL: 'http://localhost:8085',
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: 'npx http-server public -p 8085',
    url: 'http://localhost:8085',
    reuseExistingServer: !process.env.CI,
  },
});
