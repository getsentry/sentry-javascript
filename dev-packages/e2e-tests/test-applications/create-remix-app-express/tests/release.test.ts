import { expect, test } from '@playwright/test';
import { waitForError } from '@sentry-internal/test-utils';
import * as fs from 'fs';
import * as path from 'path';

const RELEASE = 'create-remix-app-express-release';

// The release only reaches the page through the production build.
test.skip(process.env.TEST_ENV === 'development', 'Needs the production build');

function listFiles(dir: string): string[] {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap(entry => (entry.isDirectory() ? listFiles(path.join(dir, entry.name)) : [path.join(dir, entry.name)]));
}

test.use({
  extraHTTPHeaders: async ({ extraHTTPHeaders }, use) => {
    await use({
      ...extraHTTPHeaders,
      'sentry-trace': `${crypto.randomUUID().replaceAll('-', '')}-1121201211212012-1`,
    });
  },
});

test('Sends the release with client-side errors', async ({ page, extraHTTPHeaders }) => {
  const traceId = extraHTTPHeaders!['sentry-trace']!.split('-')[0];
  const errorPromise = waitForError('create-remix-app-express', errorEvent => {
    if (errorEvent.contexts?.trace?.trace_id !== traceId) {
      return false;
    }
    return errorEvent.exception?.values?.[0].value === 'I am an error!';
  });

  await page.goto('/');
  await page.locator('id=exception-button').click();

  const errorEvent = await errorPromise;

  expect(errorEvent.release).toBe(RELEASE);
});

// A release in the content-hashed client chunks renames them on every release.
test('Keeps the release out of the client build', () => {
  const filesWithRelease = listFiles('build/client').filter(file => fs.readFileSync(file, 'utf-8').includes(RELEASE));

  expect(filesWithRelease).toEqual([]);
});
