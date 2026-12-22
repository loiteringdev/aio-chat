import { defineConfig } from '@playwright/test';
import base from './playwright.config';
const live = process.env.ASSURE_LOCAL === '1';
export default defineConfig({
  ...base,
  testDir: './assurance',
  name: live ? 'local-intelligence' : 'memory',
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  webServer: {
    command: live ? 'npm run start:intelligence' : 'npm start',
    url: 'http://127.0.0.1:4173',
    timeout: 20_000,
  },
});
