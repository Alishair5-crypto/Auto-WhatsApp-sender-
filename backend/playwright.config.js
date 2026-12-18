import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.js',
  fullyParallel: false,
  retries: 0,
  reporter: [['list'], ['html', { outputFolder: 'playwright-report', open: 'never' }]],
  use: {
    baseURL: 'http://127.0.0.1:4173',
    headless: true,
    screenshot: 'on',
    video: 'on',
    trace: 'retain-on-failure'
  },
  webServer: [
    {
      // Railway injects PORT for the application; pin this fixture to Playwright's port.
      command: 'PORT=4173 node test/fixtures/webhook-e2e-server.js',
      url: 'http://127.0.0.1:4173/health',
      reuseExistingServer: !process.env.CI,
      timeout: 30000
    },
    {
      command: 'PORT=4174 node test/fixtures/admin-e2e-server.js',
      url: 'http://127.0.0.1:4174/health',
      reuseExistingServer: !process.env.CI,
      timeout: 60000
    }
  ]
});
