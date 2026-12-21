import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  use: { baseURL: 'http://127.0.0.1:4173' },
  webServer: { command: 'npm start', url: 'http://127.0.0.1:4173', timeout: 20_000 },
  expect: { timeout: 9000 },
});
