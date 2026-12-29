import { FAAS_TRIGGER, SENTRY_OP, SENTRY_ORIGIN } from '@sentry/conventions/attributes';
import { FUNCTION_GCP } from '@sentry/conventions/op';
import { afterAll, describe, expect } from 'vitest';
import { cleanupChildProcesses, createEsmAndCjsTests } from '../../../utils/runner';

// The `node-firebase` E2E app covers 6.x. 7.0 added an ESM build, so this runs both builds.
describe('firebase-functions v7', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  createEsmAndCjsTests(
    __dirname,
    'scenario.mjs',
    'instrument.mjs',
    (createTestRunner, test) => {
      test('creates a span for each function run and captures its error', async () => {
        const runner = createTestRunner()
          .unordered()
          .expect({
            event: {
              exception: {
                values: [
                  {
                    value: 'scheduled function failed',
                    mechanism: { type: 'auto.function.firebase', handled: false },
                  },
                ],
              },
            },
          });
        const spansPromise = runner.collectStreamedSpans(spans => spans.length >= 2);
        await runner.start().completed();

        const spans = await spansPromise;
        expect(
          spans.map(({ attributes, status }) => ({
            trigger: attributes[FAAS_TRIGGER]?.value,
            op: attributes[SENTRY_OP]?.value,
            origin: attributes[SENTRY_ORIGIN]?.value,
            status,
          })),
        ).toEqual([
          {
            trigger: 'firestore.document.created',
            op: FUNCTION_GCP,
            origin: 'auto.function.firebase',
            status: 'ok',
          },
          { trigger: 'scheduler.scheduled', op: FUNCTION_GCP, origin: 'auto.function.firebase', status: 'error' },
        ]);
      });
    },
    { additionalDependencies: { 'firebase-functions': '^7.0.0', 'firebase-admin': '^13.0.0' } },
  );
});
