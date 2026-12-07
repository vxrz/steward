import { defineConfig } from '@playwright/test';

/**
 * Not part of the normal test run: regenerates the screenshots of docs/ANALYTICS-WALKTHROUGH.md
 * (`npm run docs:analytics-screenshots`, after `npm run build`). `SM_CHROMIUM` points at a Chromium to use instead of
 * Playwright's own.
 */
export default defineConfig({
  testDir: '.',
  testMatch: '**/*.walkthrough.ts',
  workers: 1,
  timeout: 240_000,
  reporter: [['list']],
  use: {
    serviceWorkers: 'block',
    locale: 'en-GB',
    timezoneId: 'Europe/Berlin',
    launchOptions: process.env.SM_CHROMIUM ? { executablePath: process.env.SM_CHROMIUM } : {},
  },
});
