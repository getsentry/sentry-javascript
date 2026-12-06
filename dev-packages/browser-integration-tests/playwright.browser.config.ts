import type { PlaywrightTestConfig } from '@playwright/test';
import CorePlaywrightConfig from './playwright.config';

const config: PlaywrightTestConfig = {
  ...CorePlaywrightConfig,
  workers: process.env.CI ? 6 : undefined,
  testDir: './suites',
  reporter: process.env.CI
    ? [
        ...(Array.isArray(CorePlaywrightConfig.reporter) ? CorePlaywrightConfig.reporter : []),
        ['./utils/benchmarkReporter.ts'],
      ]
    : CorePlaywrightConfig.reporter,
};

export default config;
