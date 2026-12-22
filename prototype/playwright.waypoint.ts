import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './integration',
  workers: 1,
  timeout: 75000,
  expect: { timeout: 15000 },
  use: { baseURL: 'http://waypoint.localhost:4180' },
});
