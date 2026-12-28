import type { Page, TestInfo } from '@playwright/test';

export async function setTestUser({ page }: { page: Page }, testInfo: TestInfo): Promise<void> {
  await page.addInitScript(testId => {
    Object.assign(window, { __E2E_TEST_ID__: testId });
  }, testInfo.testId);
}
