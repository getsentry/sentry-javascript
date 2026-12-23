import { DB_OPERATION_NAME } from '@sentry/conventions/attributes';
import { afterAll, describe, expect } from 'vitest';
import { cleanupChildProcesses, createEsmAndCjsTests } from '../../../utils/runner';

describe('@opentelemetry/api version mismatch', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  createEsmAndCjsTests(__dirname, 'scenario.mjs', 'instrument.mjs', (createRunner, test) => {
    test('nests spans and keeps recording after tracing was suppressed', async () => {
      await createRunner()
        .expect({
          span: container => {
            const parent = container.items.find(item => item.name === 'parent');
            const load = container.items.find(item => item.attributes[DB_OPERATION_NAME]?.value === 'load');
            const batch = container.items.find(item => item.attributes[DB_OPERATION_NAME]?.value === 'batch');

            expect(container.items).toHaveLength(3);
            expect(parent?.is_segment).toBe(true);
            expect(load?.parent_span_id).toBe(parent?.span_id);
            // Only holds if the context manager uses the AsyncLocalStorage that the integrations captured.
            expect(batch?.parent_span_id).toBe(load?.span_id);
          },
        })
        .start()
        .completed();
    });
  });
});
