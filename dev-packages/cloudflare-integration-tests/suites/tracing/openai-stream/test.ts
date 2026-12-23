import { expect, it } from 'vitest';
import {
  GEN_AI_RESPONSE_FINISH_REASONS,
  GEN_AI_RESPONSE_ID,
  GEN_AI_RESPONSE_STREAMING,
  GEN_AI_USAGE_TOTAL_TOKENS,
} from '@sentry/conventions/attributes';
import { createRunner } from '../../../runner';
import { getSpanOp, getSpansFromEnvelope } from '../../../spanUtils';

it('traces a streamed chat completion split with `tee()` and read through `toReadableStream()`', async ({ signal }) => {
  const runner = createRunner(__dirname)
    .ignore('event')
    .expect(envelope => {
      const genAiSpans = getSpansFromEnvelope(envelope).filter(span => getSpanOp(span)?.startsWith('gen_ai.'));
      expect(genAiSpans).toHaveLength(1);
      expect(genAiSpans[0]).toMatchObject({
        name: 'chat gpt-3.5-turbo',
        status: 'ok',
        attributes: {
          [GEN_AI_RESPONSE_STREAMING]: { value: true, type: 'boolean' },
          [GEN_AI_RESPONSE_ID]: { value: 'chatcmpl-stream123', type: 'string' },
          [GEN_AI_RESPONSE_FINISH_REASONS]: { value: '["stop"]', type: 'string' },
          [GEN_AI_USAGE_TOTAL_TOKENS]: { value: 11, type: 'integer' },
        },
      });
    })
    .start(signal);
  await runner.makeRequest('get', '/');
  await runner.completed();
});
