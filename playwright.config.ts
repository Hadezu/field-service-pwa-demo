import { defineConfig, devices } from '@playwright/test';

const baseURL = 'http://127.0.0.1:4206';

export default defineConfig({
  testDir: './tests/e2e',
  use: { baseURL, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'npm run dev',
    url: baseURL + '/samples/field-kit/',
    reuseExistingServer: false,
  },
});
