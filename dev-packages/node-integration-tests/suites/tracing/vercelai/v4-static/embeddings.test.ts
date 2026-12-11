import { afterAll, describe, expect } from 'vitest';
import {
  GEN_AI_EMBEDDINGS_INPUT,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_USAGE_INPUT_TOKENS,
  SENTRY_OP,
} from '@sentry/conventions/attributes';
import { cleanupChildProcesses, createEsmAndCjsTests } from '../../../../utils/runner';

describe('Vercel AI integration (v4)', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  createEsmAndCjsTests(__dirname, 'scenario-embeddings.mjs', 'instrument.mjs', (createRunner, test) => {
    test('creates embedding related spans with genAI recording disabled', async () => {
      await createRunner()
        .expect({ transaction: { transaction: 'main' } })
        .expect({
          span: container => {
            expect(container.items).toHaveLength(2);
            const embedSpan = container.items.find(span => span.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value === 10);
            expect(embedSpan!.name).toBe('embeddings mock-model-id');
            expect(embedSpan!.status).toBe('ok');
            expect(embedSpan!.attributes[SENTRY_OP].value).toBe('gen_ai.embeddings');
            expect(embedSpan!.attributes[GEN_AI_REQUEST_MODEL].value).toBe('mock-model-id');

            const embedManySpan = container.items.find(
              span => span.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value === 20,
            );
            expect(embedManySpan!.name).toBe('embeddings mock-model-id');
            expect(embedManySpan!.status).toBe('ok');
            expect(embedManySpan!.attributes[SENTRY_OP].value).toBe('gen_ai.embeddings');
          },
        })
        .start()
        .completed();
    });
  });

  createEsmAndCjsTests(__dirname, 'scenario-embeddings.mjs', 'instrument-with-pii.mjs', (createRunner, test) => {
    test('creates embedding related spans with genAI recording enabled', async () => {
      await createRunner()
        .expect({ transaction: { transaction: 'main' } })
        .expect({
          span: container => {
            expect(container.items).toHaveLength(2);
            const embedSpan = container.items.find(
              span => span.attributes[GEN_AI_EMBEDDINGS_INPUT]?.value === 'Embedding test!',
            );
            expect(embedSpan!.name).toBe('embeddings mock-model-id');
            expect(embedSpan!.status).toBe('ok');
            expect(embedSpan!.attributes[SENTRY_OP].value).toBe('gen_ai.embeddings');

            const embedManySpan = container.items.find(
              span => span.attributes[GEN_AI_EMBEDDINGS_INPUT]?.value === '["First input","Second input"]',
            );
            expect(embedManySpan!.name).toBe('embeddings mock-model-id');
            expect(embedManySpan!.status).toBe('ok');
            expect(embedManySpan!.attributes[SENTRY_OP].value).toBe('gen_ai.embeddings');
          },
        })
        .start()
        .completed();
    });
  });
});
