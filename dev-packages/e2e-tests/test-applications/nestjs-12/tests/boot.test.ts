import { expect, test } from '@playwright/test';

test('Boots without Nest warnings about SDK classes', async ({ baseURL }) => {
  const response = await fetch(`${baseURL}/boot-warnings`);
  const warnings: string[] = await response.json();

  expect(warnings.filter(warning => warning.includes('Sentry'))).toEqual([]);
});
