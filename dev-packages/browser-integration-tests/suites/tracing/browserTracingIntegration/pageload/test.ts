import { expect } from '@playwright/test';
import { SDK_VERSION, SEMANTIC_ATTRIBUTE_SENTRY_SAMPLE_RATE } from '@sentry/core';
import {
  SENTRY_IS_LOCALHOST,
  CULTURE_CALENDAR,
  CULTURE_LOCALE,
  CULTURE_TIMEZONE,
  DEVICE_PROCESSOR_COUNT,
  BROWSER_PERFORMANCE_NAVIGATION_ACTIVATION_START,
  BROWSER_PERFORMANCE_TIME_ORIGIN,
  BROWSER_WEB_VITAL_TTFB_REQUEST_TIME,
  NETWORK_CONNECTION_EFFECTIVE_TYPE,
  NETWORK_CONNECTION_RTT,
  BROWSER_WEB_VITAL_TTFB_VALUE,
  SENTRY_IDLE_SPAN_FINISH_REASON,
  BROWSER_NAVIGATION_TYPE,
  SENTRY_SEGMENT_NAME_SOURCE,
  SENTRY_SEGMENT_ID,
  SENTRY_SEGMENT_NAME,
  SENTRY_SDK_NAME,
  SENTRY_SDK_VERSION,
  SENTRY_TRACE_LIFECYCLE,
  URL_FULL,
  URL_PATH,
  USER_AGENT_ORIGINAL,
  SENTRY_ENVIRONMENT,
  SENTRY_SDK_INTEGRATIONS,
  SENTRY_OP,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { sentryTest } from '../../../../utils/fixtures';
import { shouldSkipTracingTest } from '../../../../utils/helpers';
import {
  collectStreamedSpans,
  getSpanOp,
  getSpansFromEnvelope,
  waitForStreamedSpanEnvelope,
} from '../../../../utils/spanUtils';

sentryTest.skip(shouldSkipTracingTest(), 'Requires tracing');

sentryTest(
  'creates a pageload streamed span envelope with url as pageload span name source',
  async ({ browserName, getLocalTestUrl, page }) => {
    const collectedSpans = collectStreamedSpans(page);
    const spanEnvelopePromise = waitForStreamedSpanEnvelope(
      page,
      env => !!getSpansFromEnvelope(env).find(s => getSpanOp(s) === 'pageload'),
    );

    const url = await getLocalTestUrl({ testDir: __dirname });
    await page.goto(url);

    const spanEnvelope = await spanEnvelopePromise;
    const envelopeHeader = spanEnvelope[0];
    const envelopeItem = spanEnvelope[1];
    const spans = envelopeItem[0][1].items;
    const pageloadSpan = spans.find(s => getSpanOp(s) === 'pageload');

    const timeOrigin = await page.evaluate<number>('window._testBaseTimestamp');

    expect(envelopeHeader).toEqual({
      sdk: {
        name: 'sentry.javascript.browser',
        version: SDK_VERSION,
      },
      sent_at: expect.any(String),
      trace: {
        environment: 'production',
        public_key: 'public',
        sample_rand: expect.any(String),
        sample_rate: '1',
        sampled: 'true',
        trace_id: expect.stringMatching(/^[\da-f]{32}$/),
      },
    });

    const numericSampleRand = parseFloat(envelopeHeader.trace!.sample_rand!);
    const traceId = envelopeHeader.trace!.trace_id;

    expect(Number.isNaN(numericSampleRand)).toBe(false);

    expect(envelopeItem[0][0].item_count).toBe(spans.length);
    await page.evaluate(() => (window as any).Sentry.flush());
    expect(collectedSpans.filter(span => !span.is_segment)).not.toHaveLength(0);

    expect(pageloadSpan?.start_timestamp).toBeCloseTo(timeOrigin, 1);

    expect(pageloadSpan).toEqual({
      attributes: {
        [SENTRY_IS_LOCALHOST]: { value: false, type: 'boolean' },
        [CULTURE_CALENDAR]: {
          type: 'string',
          value: expect.any(String),
        },
        [CULTURE_LOCALE]: {
          type: 'string',
          value: expect.any(String),
        },
        [CULTURE_TIMEZONE]: {
          type: 'string',
          value: expect.any(String),
        },
        [USER_AGENT_ORIGINAL]: {
          type: 'string',
          value: expect.any(String),
        },
        [URL_FULL]: {
          type: 'string',
          value: 'http://sentry-test.io/index.html',
        },
        [URL_PATH]: {
          type: 'string',
          value: '/index.html',
        },
        [DEVICE_PROCESSOR_COUNT]: {
          type: expect.stringMatching(/^(integer)|(double)$/),
          value: expect.any(Number),
        },
        [BROWSER_PERFORMANCE_NAVIGATION_ACTIVATION_START]: {
          type: expect.stringMatching(/^(integer)|(double)$/),
          value: expect.any(Number),
        },
        [BROWSER_PERFORMANCE_TIME_ORIGIN]: {
          type: expect.stringMatching(/^(integer)|(double)$/),
          value: expect.any(Number),
        },
        [BROWSER_WEB_VITAL_TTFB_REQUEST_TIME]: {
          type: expect.stringMatching(/^(integer)|(double)$/),
          value: expect.any(Number),
        },
        ...(browserName !== 'webkit' && {
          [NETWORK_CONNECTION_EFFECTIVE_TYPE]: {
            type: 'string',
            value: expect.any(String),
          },
          [NETWORK_CONNECTION_RTT]: {
            type: expect.stringMatching(/^(integer)|(double)$/),
            value: expect.any(Number),
          },
          [BROWSER_WEB_VITAL_TTFB_VALUE]: {
            type: expect.stringMatching(/^(integer)|(double)$/),
            value: expect.any(Number),
          },
          [BROWSER_NAVIGATION_TYPE]: {
            type: 'string',
            value: 'navigate',
          },
        }),
        [SENTRY_IDLE_SPAN_FINISH_REASON]: {
          type: 'string',
          value: 'idleTimeout',
        },
        [SENTRY_OP]: {
          type: 'string',
          value: 'pageload',
        },
        [SENTRY_ORIGIN]: {
          type: 'string',
          value: 'auto.pageload.browser',
        },
        [SEMANTIC_ATTRIBUTE_SENTRY_SAMPLE_RATE]: {
          type: 'integer',
          value: 1,
        },
        [SENTRY_SDK_NAME]: {
          type: 'string',
          value: 'sentry.javascript.browser',
        },
        [SENTRY_SDK_VERSION]: {
          type: 'string',
          value: SDK_VERSION,
        },
        [SENTRY_SDK_INTEGRATIONS]: {
          type: 'array',
          value: expect.arrayContaining(['BrowserTracing', 'SpanStreaming']),
        },
        [SENTRY_SEGMENT_ID]: {
          type: 'string',
          value: pageloadSpan?.span_id,
        },
        [SENTRY_SEGMENT_NAME]: {
          type: 'string',
          value: 'Pageload',
        },
        [SENTRY_SEGMENT_NAME_SOURCE]: {
          type: 'string',
          value: 'url',
        },
        [SENTRY_ENVIRONMENT]: {
          type: 'string',
          value: 'production',
        },
        [SENTRY_TRACE_LIFECYCLE]: {
          type: 'string',
          value: 'stream',
        },
      },
      end_timestamp: expect.any(Number),
      is_segment: true,
      name: 'Pageload',
      span_id: expect.stringMatching(/^[\da-f]{16}$/),
      start_timestamp: expect.any(Number),
      status: 'ok',
      trace_id: traceId,
    });
  },
);
