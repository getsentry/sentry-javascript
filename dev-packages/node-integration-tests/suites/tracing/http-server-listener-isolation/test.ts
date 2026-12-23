import type { Event } from '@sentry/core';
import { afterAll, describe, expect } from 'vitest';
import { cleanupChildProcesses, createEsmAndCjsTests } from '../../../utils/runner';

const CASES = [
  { path: '/request-end', user: 'alice' },
  { path: '/request-end', user: undefined },
  { path: '/response-finish', user: 'alice' },
  { path: '/response-finish', user: undefined },
];

function expectEventOfRequest(event: Event, { path, user }: (typeof CASES)[number]): void {
  expect(event.exception?.values?.[0]?.value).toBe(`${path} ${user || 'anonymous'}`);
  expect(event.user?.id).toBe(user);
  expect(event.transaction).toBe(`POST ${path}`);
  expect(event.request?.method).toBe('POST');
  expect(event.request?.url).toMatch(new RegExp(`^http://localhost:\\d+${path}$`));
}

// Node fires these listeners outside of the request's async context.
// See https://github.com/getsentry/sentry-javascript/issues/27733
describe('listeners on the raw request and response', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  createEsmAndCjsTests(__dirname, 'scenario.mjs', 'instrument.mjs', (createRunner, test) => {
    test('use the isolation scope and span of their request', async () => {
      const runner = createRunner().ignore('transaction');
      for (const testCase of CASES) {
        runner.expect({
          event: event => {
            expectEventOfRequest(event, testCase);
            expect(event.tags?.server_span_id).toMatch(/^[\da-f]{16}$/);
            expect(event.contexts?.trace?.span_id).toBe(event.tags?.server_span_id);
          },
        });
      }
      await runner.start().completed();
    });
  });

  createEsmAndCjsTests(__dirname, 'scenario.mjs', 'instrument-no-tracing.mjs', (createRunner, test) => {
    test('use the isolation scope of their request without tracing', async () => {
      const runner = createRunner();
      for (const testCase of CASES) {
        runner.expect({ event: event => expectEventOfRequest(event, testCase) });
      }
      await runner.start().completed();
    });
  });
});
