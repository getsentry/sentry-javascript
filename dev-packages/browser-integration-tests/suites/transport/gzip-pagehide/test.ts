import { expect } from '@playwright/test';
import type { Envelope, SerializedStreamedSpan } from '@sentry/core';
import { parseEnvelope } from '@sentry/core';
import { gunzipSync } from 'node:zlib';
import { sentryTest } from '../../../utils/fixtures';
import { shouldSkipTracingTest } from '../../../utils/helpers';
import { getSpanOp } from '../../../utils/spanUtils';

sentryTest.skip(shouldSkipTracingTest());

sentryTest(
  'sends the pageload span when the page is left while it is being compressed @firefox',
  async ({ getLocalTestUrl, page }) => {
    const url = await getLocalTestUrl({ testDir: __dirname });
    await page.goto(url);
    await page.waitForFunction(() => !!(window as { Sentry?: { getActiveSpan(): unknown } }).Sentry?.getActiveSpan());

    await page.reload();

    const requests: Array<{ gzip: boolean; body: string }> = await page.evaluate(() =>
      JSON.parse(sessionStorage.getItem('requests') || '[]'),
    );
    const spans = requests.flatMap(({ gzip, body }) => {
      const envelope = parseEnvelope(gzip ? gunzipSync(Buffer.from(body, 'base64')) : body) as Envelope;
      return envelope[1].flatMap(([header, payload]) =>
        header.type === 'span' ? (payload as { items: SerializedStreamedSpan[] }).items : [],
      );
    });
    expect(spans.map(getSpanOp)).toContain('pageload');
  },
);
