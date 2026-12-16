/* eslint-disable no-empty-pattern */
import { test as base } from '@playwright/test';
import { SDK_VERSION } from '@sentry/browser';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { generatePage } from './generatePage';

export const TEST_HOST = 'http://sentry-test.io';

const getAsset = (assetDir: string, asset: string): string => {
  const assetPath = `${assetDir}/${asset}`;

  // Try to find the asset in the same directory
  if (fs.existsSync(assetPath)) {
    return assetPath;
  }

  // Else, try to find it in the parent directory
  const parentDirAssetPath = `${path.dirname(assetDir)}/${asset}`;

  if (fs.existsSync(parentDirAssetPath)) {
    return parentDirAssetPath;
  }

  // Else use a static asset
  return `utils/defaults/${asset}`;
};

export type TestFixtures = {
  _autoSnapshotSuffix: void;
  _benchmarkTiming: void;
  testDir: string;
  getLocalTestUrl: (options: {
    testDir: string;
    skipRouteHandler?: boolean;
    skipDsnRouteHandler?: boolean;
    handleLazyLoadedFeedback?: boolean;
    responseHeaders?: Record<string, string>;
  }) => Promise<string>;
  forceFlushReplay: () => Promise<string>;
  enableConsole: () => void;
  runInChromium: (fn: (...args: unknown[]) => unknown, args?: unknown[]) => unknown;
  runInFirefox: (fn: (...args: unknown[]) => unknown, args?: unknown[]) => unknown;
  runInWebkit: (fn: (...args: unknown[]) => unknown, args?: unknown[]) => unknown;
  runInSingleBrowser: (
    browser: 'chromium' | 'firefox' | 'webkit',
    fn: (...args: unknown[]) => unknown,
    args?: unknown[],
  ) => unknown;
};

const fixtureTimings = new Map<string, { compilationMs: number; builds: number }>();

const sentryTest = base.extend<TestFixtures>({
  _benchmarkTiming: [
    async ({}, use, testInfo) => {
      if (process.env.PW_BUNDLE !== 'esm') {
        await use();
        return;
      }

      const timing = { compilationMs: 0, builds: 0 };
      fixtureTimings.set(testInfo.testId, timing);
      const started = performance.now();
      try {
        await use();
      } finally {
        const totalMs = Math.round(performance.now() - started);
        fixtureTimings.delete(testInfo.testId);
        // oxlint-disable-next-line no-console
        console.log(
          'BROWSER_FIXTURE_TIMING',
          JSON.stringify({
            testId: testInfo.testId,
            file: path.relative(process.cwd(), testInfo.file),
            title: testInfo.title,
            worker: testInfo.workerIndex,
            totalMs,
            compilationMs: Math.round(timing.compilationMs),
            builds: timing.builds,
          }),
        );
      }
    },
    { auto: true },
  ],
  _autoSnapshotSuffix: [
    async ({}, use, testInfo) => {
      testInfo.snapshotSuffix = '';
      await use();
    },
    { auto: true },
  ],

  getLocalTestUrl: ({ page }, use, testInfo) => {
    return use(
      async ({
        testDir,
        skipRouteHandler = false,
        skipDsnRouteHandler = false,
        handleLazyLoadedFeedback = false,
        responseHeaders = {},
      }) => {
        const pagePath = `${TEST_HOST}/index.html`;

        const tmpDir = path.join(testDir, 'dist', crypto.randomUUID());

        const started = performance.now();
        await build(testDir, tmpDir);
        const timing = fixtureTimings.get(testInfo.testId);
        if (timing) {
          timing.compilationMs += performance.now() - started;
          timing.builds++;
        }

        // If skipping route handlers we return the tmp dir instead of adding the handler
        // This way, this can be handled by the caller manually
        if (skipRouteHandler) {
          return tmpDir;
        }

        if (!skipDsnRouteHandler) {
          await page.route(/^https:\/\/dsn\.ingest\.sentry\.io\//, route => {
            return route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({ id: 'test-id' }),
            });
          });
        }

        await page.route(`${TEST_HOST}/*.*`, route => {
          const file = new URL(route.request().url()).pathname.split('/').pop();
          const filePath = path.resolve(tmpDir, `./${file}`);

          return fs.existsSync(filePath)
            ? route.fulfill({ path: filePath, headers: responseHeaders })
            : route.continue();
        });

        if (handleLazyLoadedFeedback) {
          // Ensure feedback can be lazy loaded
          await page.route(`https://browser.sentry-cdn.com/${SDK_VERSION}/feedback-modal.min.js`, route => {
            const filePath = path.resolve(tmpDir, './feedback-modal.bundle.js');
            if (!fs.existsSync(filePath)) {
              throw new Error(`Feedback modal bundle (${filePath}) not found`);
            }
            return route.fulfill({ path: filePath });
          });

          await page.route(`https://browser.sentry-cdn.com/${SDK_VERSION}/feedback-screenshot.min.js`, route => {
            const filePath = path.resolve(tmpDir, './feedback-screenshot.bundle.js');
            if (!fs.existsSync(filePath)) {
              throw new Error(`Feedback screenshot bundle (${filePath}) not found`);
            }
            return route.fulfill({ path: filePath });
          });
        }

        return pagePath;
      },
    );
  },
  runInChromium: ({ runInSingleBrowser }, use) => {
    return use((fn, args) => runInSingleBrowser('chromium', fn, args));
  },
  runInFirefox: ({ runInSingleBrowser }, use) => {
    return use((fn, args) => runInSingleBrowser('firefox', fn, args));
  },
  runInWebkit: ({ runInSingleBrowser }, use) => {
    return use((fn, args) => runInSingleBrowser('webkit', fn, args));
  },
  runInSingleBrowser: ({ browserName }, use) => {
    return use((browser, fn, args = []) => {
      if (browserName !== browser) {
        return;
      }

      return fn(...args);
    });
  },

  forceFlushReplay: ({ page }, use) => {
    return use(() =>
      page.evaluate(`
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: function () {
          return 'hidden';
        },
      });
      document.dispatchEvent(new Event('visibilitychange'));
    `),
    );
  },

  enableConsole: ({ page }, use) => {
    return use(() =>
      // eslint-disable-next-line no-console
      page.on('console', msg => console.log(msg.text())),
    );
  },
});

export { sentryTest };

async function build(testDir: string, tmpDir: string): Promise<void> {
  const subject = getAsset(testDir, 'subject.js');
  const template = getAsset(testDir, 'template.html');
  const init = getAsset(testDir, 'init.js');

  await generatePage(init, subject, template, tmpDir);

  const additionalPages = fs
    .readdirSync(testDir)
    .filter(filename => filename.startsWith('page-') && filename.endsWith('.html'));

  for (const pageFilename of additionalPages) {
    // create a new page with the same subject and init as before
    const subject = getAsset(testDir, 'subject.js');
    const pageFile = getAsset(testDir, pageFilename);
    const init = getAsset(testDir, 'init.js');
    await generatePage(init, subject, pageFile, tmpDir, pageFilename);
  }
}
