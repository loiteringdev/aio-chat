import { defineConfig } from '@playwright/test';
import base from './playwright.config';

// Separate opt-in command. Never enable the live provider just because .env exists.
export default defineConfig({
  ...base,
  name: 'local-intelligence',
  testIgnore: '**/local.spec.ts',
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 20_000 },
  webServer: { command: 'npm run start:intelligence', url: 'http://127.0.0.1:4173', timeout: 20_000 },
});
