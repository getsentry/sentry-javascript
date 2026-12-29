import { GEN_AI_RESPONSE_STREAMING, SENTRY_OP, SENTRY_ORIGIN } from '@sentry/conventions/attributes';
import { afterAll, describe, expect } from 'vitest';
import { cleanupChildProcesses, createEsmAndCjsTests } from '../../../../utils/runner';

// The main suite runs on 1.x. Its scenario needs `embeddings`, which 0.3 does not have.
describe('Groq integration (0.3.0)', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  createEsmAndCjsTests(
    __dirname,
    'scenario.mjs',
    'instrument.mjs',
    (createRunner, test) => {
      test('creates a span for each chat completion', async () => {
        await createRunner()
          .expect({
            span: container => {
              const spans = container.items.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.groq');
              expect(
                spans.map(({ name, status, attributes }) => ({
                  name,
                  status,
                  op: attributes[SENTRY_OP]?.value,
                  streaming: attributes[GEN_AI_RESPONSE_STREAMING]?.value ?? false,
                })),
              ).toEqual([
                { name: 'chat llama-3.3-70b-versatile', status: 'ok', op: 'gen_ai.chat', streaming: false },
                { name: 'chat llama-3.1-8b-instant', status: 'ok', op: 'gen_ai.chat', streaming: true },
              ]);
            },
          })
          .start()
          .completed();
      });
    },
    { additionalDependencies: { 'groq-sdk': '0.3.0' } },
  );
});
