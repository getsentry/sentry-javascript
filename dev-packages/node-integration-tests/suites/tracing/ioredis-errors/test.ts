import { DB_QUERY_TEXT, SENTRY_STATUS_MESSAGE } from '@sentry/conventions/attributes';
import { afterAll, describe, expect } from 'vitest';
import { cleanupChildProcesses, createEsmAndCjsTests } from '../../../utils/runner';

describe('ioredis errors', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  createEsmAndCjsTests(__dirname, 'scenario.mjs', 'instrument.mjs', (createTestRunner, test) => {
    test('reports only the errors that the user does not handle', async () => {
      await createTestRunner()
        // The other errors happen earlier, so an event for one of them would arrive first and fail the test.
        .expect({ event: { exception: { values: [{ value: 'ERR cannot increment unhandled-key' }] } } })
        .expect({
          span: container => {
            const failedSpans = container.items
              .filter(item => item.status === 'error')
              .map(item => [
                item.attributes[DB_QUERY_TEXT]?.value ?? item.name,
                item.attributes[SENTRY_STATUS_MESSAGE]?.value,
              ]);

            expect(failedSpans).toEqual([
              ['incr queued-key', 'ERR cannot increment queued-key'],
              ['incr callback-key', 'ERR cannot increment callback-key'],
              ['incr pipeline-key', 'ERR cannot increment pipeline-key'],
              ['connect', 'Redis is already connecting/connected'],
              ['incr closed-key', 'Connection is closed.'],
            ]);
          },
        })
        .start()
        .completed();
    });
  });
});
