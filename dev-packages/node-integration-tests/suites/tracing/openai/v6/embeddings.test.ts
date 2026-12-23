import type { SerializedStreamedSpanContainer } from '@sentry/core';
import { afterAll, describe, expect } from 'vitest';
import {
  GEN_AI_EMBEDDINGS_INPUT,
  GEN_AI_OPERATION_NAME,
  GEN_AI_PROVIDER_NAME,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_RESPONSE_MODEL,
  GEN_AI_USAGE_INPUT_TOKENS,
  GEN_AI_USAGE_TOTAL_TOKENS,
  SENTRY_OP,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import {
  GEN_AI_REQUEST_DIMENSIONS_ATTRIBUTE,
  GEN_AI_REQUEST_ENCODING_FORMAT_ATTRIBUTE,
} from '../../../../../../packages/server-utils/src/ai/core/gen-ai-attributes';
import { cleanupChildProcesses, createEsmAndCjsTests } from '../../../../utils/runner';

describe('OpenAI integration (V6)', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  createEsmAndCjsTests(
    __dirname,
    'scenario-embeddings.mjs',
    'instrument.mjs',
    (createRunner, test) => {
      test('creates openai related spans with genAI recording disabled (v6)', async () => {
        let receivedSpans: SerializedStreamedSpanContainer['items'] = [];

        await createRunner()
          .unordered()
          .expect({
            span: container => {
              expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
              receivedSpans = container.items;
            },
          })
          .start()
          .completed();

        const spans = receivedSpans.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.openai');
        expect(spans).toHaveLength(3);
        const singleEmbeddingSpan = spans.find(
          span =>
            span.name === 'embeddings text-embedding-3-small' &&
            span.attributes[GEN_AI_REQUEST_DIMENSIONS_ATTRIBUTE] !== undefined,
        );
        expect(singleEmbeddingSpan!.status).toBe('ok');
        expect(singleEmbeddingSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({
          type: 'string',
          value: 'embeddings',
        });
        expect(singleEmbeddingSpan!.attributes[SENTRY_OP]).toEqual({
          type: 'string',
          value: 'gen_ai.embeddings',
        });
        expect(singleEmbeddingSpan!.attributes[SENTRY_ORIGIN]).toEqual({
          type: 'string',
          value: 'auto.ai.openai',
        });
        expect(singleEmbeddingSpan!.attributes[GEN_AI_PROVIDER_NAME]).toEqual({
          type: 'string',
          value: 'openai',
        });
        expect(singleEmbeddingSpan!.attributes[GEN_AI_REQUEST_MODEL]).toEqual({
          type: 'string',
          value: 'text-embedding-3-small',
        });
        expect(singleEmbeddingSpan!.attributes[GEN_AI_REQUEST_ENCODING_FORMAT_ATTRIBUTE]).toEqual({
          type: 'string',
          value: 'float',
        });
        expect(singleEmbeddingSpan!.attributes[GEN_AI_REQUEST_DIMENSIONS_ATTRIBUTE]).toEqual({
          type: 'integer',
          value: 1536,
        });
        expect(singleEmbeddingSpan!.attributes[GEN_AI_RESPONSE_MODEL]).toEqual({
          type: 'string',
          value: 'text-embedding-3-small',
        });
        expect(singleEmbeddingSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS]).toEqual({
          type: 'integer',
          value: 10,
        });
        expect(singleEmbeddingSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS]).toEqual({
          type: 'integer',
          value: 10,
        });

        const errorEmbeddingSpan = spans.find(span => span.name === 'embeddings error-model');
        expect(errorEmbeddingSpan!.status).toBe('error');
        expect(errorEmbeddingSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({
          type: 'string',
          value: 'embeddings',
        });
        expect(errorEmbeddingSpan!.attributes[SENTRY_OP]).toEqual({
          type: 'string',
          value: 'gen_ai.embeddings',
        });
        expect(errorEmbeddingSpan!.attributes[SENTRY_ORIGIN]).toEqual({
          type: 'string',
          value: 'auto.ai.openai',
        });
        expect(errorEmbeddingSpan!.attributes[GEN_AI_PROVIDER_NAME]).toEqual({
          type: 'string',
          value: 'openai',
        });
        expect(errorEmbeddingSpan!.attributes[GEN_AI_REQUEST_MODEL]).toEqual({
          type: 'string',
          value: 'error-model',
        });

        const multiEmbeddingSpan = spans.find(
          span =>
            span.name === 'embeddings text-embedding-3-small' &&
            span.attributes[GEN_AI_REQUEST_DIMENSIONS_ATTRIBUTE] === undefined,
        );
        expect(multiEmbeddingSpan!.status).toBe('ok');
        expect(multiEmbeddingSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({
          type: 'string',
          value: 'embeddings',
        });
        expect(multiEmbeddingSpan!.attributes[SENTRY_OP]).toEqual({
          type: 'string',
          value: 'gen_ai.embeddings',
        });
        expect(multiEmbeddingSpan!.attributes[SENTRY_ORIGIN]).toEqual({
          type: 'string',
          value: 'auto.ai.openai',
        });
        expect(multiEmbeddingSpan!.attributes[GEN_AI_PROVIDER_NAME]).toEqual({
          type: 'string',
          value: 'openai',
        });
        expect(multiEmbeddingSpan!.attributes[GEN_AI_REQUEST_MODEL]).toEqual({
          type: 'string',
          value: 'text-embedding-3-small',
        });
        expect(multiEmbeddingSpan!.attributes[GEN_AI_RESPONSE_MODEL]).toEqual({
          type: 'string',
          value: 'text-embedding-3-small',
        });
        expect(multiEmbeddingSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS]).toEqual({
          type: 'integer',
          value: 10,
        });
        expect(multiEmbeddingSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS]).toEqual({
          type: 'integer',
          value: 10,
        });
      });
    },
    {
      additionalDependencies: {
        openai: '6.0.0',
      },
    },
  );

  createEsmAndCjsTests(
    __dirname,
    'scenario-embeddings.mjs',
    'instrument-with-pii.mjs',
    (createRunner, test) => {
      test('creates openai related spans with genAI recording enabled (v6)', async () => {
        let receivedSpans: SerializedStreamedSpanContainer['items'] = [];

        await createRunner()
          .unordered()
          .expect({
            span: container => {
              expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
              receivedSpans = container.items;
            },
          })
          .start()
          .completed();

        const spans = receivedSpans.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.openai');
        expect(spans).toHaveLength(3);
        const singleEmbeddingSpan = spans.find(
          span => span.attributes[GEN_AI_EMBEDDINGS_INPUT]?.value === 'Embedding test!',
        );
        expect(singleEmbeddingSpan!.name).toBe('embeddings text-embedding-3-small');
        expect(singleEmbeddingSpan!.status).toBe('ok');
        expect(singleEmbeddingSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({
          type: 'string',
          value: 'embeddings',
        });
        expect(singleEmbeddingSpan!.attributes[SENTRY_OP]).toEqual({
          type: 'string',
          value: 'gen_ai.embeddings',
        });
        expect(singleEmbeddingSpan!.attributes[SENTRY_ORIGIN]).toEqual({
          type: 'string',
          value: 'auto.ai.openai',
        });
        expect(singleEmbeddingSpan!.attributes[GEN_AI_PROVIDER_NAME]).toEqual({
          type: 'string',
          value: 'openai',
        });
        expect(singleEmbeddingSpan!.attributes[GEN_AI_REQUEST_MODEL]).toEqual({
          type: 'string',
          value: 'text-embedding-3-small',
        });
        expect(singleEmbeddingSpan!.attributes[GEN_AI_REQUEST_ENCODING_FORMAT_ATTRIBUTE]).toEqual({
          type: 'string',
          value: 'float',
        });
        expect(singleEmbeddingSpan!.attributes[GEN_AI_REQUEST_DIMENSIONS_ATTRIBUTE]).toEqual({
          type: 'integer',
          value: 1536,
        });
        expect(singleEmbeddingSpan!.attributes[GEN_AI_EMBEDDINGS_INPUT]).toEqual({
          type: 'string',
          value: 'Embedding test!',
        });
        expect(singleEmbeddingSpan!.attributes[GEN_AI_RESPONSE_MODEL]).toEqual({
          type: 'string',
          value: 'text-embedding-3-small',
        });
        expect(singleEmbeddingSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS]).toEqual({
          type: 'integer',
          value: 10,
        });
        expect(singleEmbeddingSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS]).toEqual({
          type: 'integer',
          value: 10,
        });

        const errorEmbeddingSpan = spans.find(
          span => span.attributes[GEN_AI_EMBEDDINGS_INPUT]?.value === 'Error embedding test!',
        );
        expect(errorEmbeddingSpan!.name).toBe('embeddings error-model');
        expect(errorEmbeddingSpan!.status).toBe('error');
        expect(errorEmbeddingSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({
          type: 'string',
          value: 'embeddings',
        });
        expect(errorEmbeddingSpan!.attributes[SENTRY_OP]).toEqual({
          type: 'string',
          value: 'gen_ai.embeddings',
        });
        expect(errorEmbeddingSpan!.attributes[SENTRY_ORIGIN]).toEqual({
          type: 'string',
          value: 'auto.ai.openai',
        });
        expect(errorEmbeddingSpan!.attributes[GEN_AI_PROVIDER_NAME]).toEqual({
          type: 'string',
          value: 'openai',
        });
        expect(errorEmbeddingSpan!.attributes[GEN_AI_REQUEST_MODEL]).toEqual({
          type: 'string',
          value: 'error-model',
        });
        expect(errorEmbeddingSpan!.attributes[GEN_AI_EMBEDDINGS_INPUT]).toEqual({
          type: 'string',
          value: 'Error embedding test!',
        });

        const multiEmbeddingSpan = spans.find(
          span =>
            span.attributes[GEN_AI_EMBEDDINGS_INPUT]?.value ===
            '["First input text","Second input text","Third input text"]',
        );
        expect(multiEmbeddingSpan!.name).toBe('embeddings text-embedding-3-small');
        expect(multiEmbeddingSpan!.status).toBe('ok');
        expect(multiEmbeddingSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({
          type: 'string',
          value: 'embeddings',
        });
        expect(multiEmbeddingSpan!.attributes[SENTRY_OP]).toEqual({
          type: 'string',
          value: 'gen_ai.embeddings',
        });
        expect(multiEmbeddingSpan!.attributes[SENTRY_ORIGIN]).toEqual({
          type: 'string',
          value: 'auto.ai.openai',
        });
        expect(multiEmbeddingSpan!.attributes[GEN_AI_PROVIDER_NAME]).toEqual({
          type: 'string',
          value: 'openai',
        });
        expect(multiEmbeddingSpan!.attributes[GEN_AI_REQUEST_MODEL]).toEqual({
          type: 'string',
          value: 'text-embedding-3-small',
        });
        expect(multiEmbeddingSpan!.attributes[GEN_AI_EMBEDDINGS_INPUT]).toEqual({
          type: 'string',
          value: '["First input text","Second input text","Third input text"]',
        });
        expect(multiEmbeddingSpan!.attributes[GEN_AI_RESPONSE_MODEL]).toEqual({
          type: 'string',
          value: 'text-embedding-3-small',
        });
        expect(multiEmbeddingSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS]).toEqual({
          type: 'integer',
          value: 10,
        });
        expect(multiEmbeddingSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS]).toEqual({
          type: 'integer',
          value: 10,
        });
      });
    },
    {
      additionalDependencies: {
        openai: '6.0.0',
      },
    },
  );
});
