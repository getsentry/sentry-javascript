import { HTTP_REQUEST_METHOD, URL_FULL, URL_DOMAIN } from '@sentry/conventions/attributes';
import http from 'http';
import type { AddressInfo } from 'net';
import { expect } from '@playwright/test';
import { sentryTest } from '../../../../utils/fixtures';
import { shouldSkipTracingTest } from '../../../../utils/helpers';
import { getSpanOp, waitForStreamedSpan } from '../../../../utils/spanUtils';

sentryTest.skip(shouldSkipTracingTest(), 'Requires tracing');

sentryTest(
  'creates an http.client.stream sibling span when fetchStreamPerformanceIntegration is used',
  async ({ getLocalTestUrl, page }) => {
    // Real server that responds with SSE headers and no content-length.
    // Playwright's route.fulfill always adds content-length, so we proxy through
    // a real server to get authentic streaming response headers.
    const server = await new Promise<http.Server>(resolve => {
      const s = http.createServer((req, res) => {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
          'Access-Control-Allow-Origin': '*',
        });
        res.end('data: ok\n\n');
      });
      s.listen(0, () => resolve(s));
    });

    const port = (server.address() as AddressInfo).port;

    try {
      await page.route('http://sentry-test-site.example/*', async route => {
        const response = await route.fetch({ url: `http://localhost:${port}/sse` });
        await route.fulfill({ response });
      });

      const url = await getLocalTestUrl({ testDir: __dirname });

      // Wait for each span type separately since they may arrive in different envelopes
      const httpSpanPromise = waitForStreamedSpan(page, span => getSpanOp(span) === 'http.client');
      const streamSpanPromise = waitForStreamedSpan(page, span => getSpanOp(span) === 'http.client.stream');

      await page.goto(url);

      const [requestSpan, streamSpan] = await Promise.all([httpSpanPromise, streamSpanPromise]);

      expect(requestSpan).toMatchObject({
        name: 'GET sentry-test-site.example',
        status: 'ok',
      });

      // `http.client.stream` follows the same name rules as `http.client`.
      expect(streamSpan).toMatchObject({
        name: 'GET sentry-test-site.example',
        attributes: expect.objectContaining({
          [HTTP_REQUEST_METHOD]: { type: 'string', value: 'GET' },
          [URL_FULL]: { type: 'string', value: 'http://sentry-test-site.example/delayed' },
          [URL_DOMAIN]: { type: 'string', value: 'sentry-test-site.example' },
          type: { type: 'string', value: 'fetch' },
        }),
      });

      expect(streamSpan.parent_span_id).toBe(requestSpan.parent_span_id);
      expect(streamSpan.trace_id).toBe(requestSpan.trace_id);
      // The body is complete when the headers arrive, so the span can end in the same clock tick in which it starts.
      expect(streamSpan.end_timestamp).toBeGreaterThanOrEqual(streamSpan.start_timestamp);
    } finally {
      server.close();
    }
  },
);
