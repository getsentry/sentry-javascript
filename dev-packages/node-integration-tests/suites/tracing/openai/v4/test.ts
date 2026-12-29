import { GEN_AI_REQUEST_MODEL, GEN_AI_USAGE_TOTAL_TOKENS, SENTRY_ORIGIN } from '@sentry/conventions/attributes';
import { afterAll, describe, expect } from 'vitest';
import { cleanupChildProcesses, createEsmAndCjsTests } from '../../../../utils/runner';

// The last version before chat completions moved to another file.
describe('OpenAI integration (V4)', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  createEsmAndCjsTests(
    __dirname,
    'scenario.mjs',
    'instrument.mjs',
    (createRunner, test) => {
      test('creates spans for chat completions', async () => {
        await createRunner()
          .expect({
            span: container => {
              const spans = container.items.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.openai');
              expect(spans.map(span => span.attributes[GEN_AI_REQUEST_MODEL]?.value)).toEqual([
                'gpt-create',
                'gpt-stream',
              ]);
              for (const span of spans) {
                expect(span.status).toBe('ok');
                expect(span.attributes[GEN_AI_USAGE_TOTAL_TOKENS]?.value).toEqual(expect.any(Number));
              }
            },
          })
          .start()
          .completed();
      });
    },
    { additionalDependencies: { openai: '4.84.1' } },
  );
});
