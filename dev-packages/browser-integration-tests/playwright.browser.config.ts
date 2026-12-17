import { availableParallelism } from 'node:os';
import type { PlaywrightTestConfig } from '@playwright/test';
import CorePlaywrightConfig from './playwright.config';

const config: PlaywrightTestConfig = {
  ...CorePlaywrightConfig,
  workers: process.env.CI ? (availableParallelism() >= 8 ? 8 : 6) : undefined,
  testDir: './suites',
};

export default config;
