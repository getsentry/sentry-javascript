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
            const child = container.items.find(item => item.name === 'child');

            expect(parent?.is_segment).toBe(true);
            expect(child?.parent_span_id).toBe(parent?.span_id);
            expect(child?.trace_id).toBe(parent?.trace_id);
          },
        })
        .start()
        .completed();
    });
  });
});
