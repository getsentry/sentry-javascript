import { expect, it } from 'vitest';
import {
  GEN_AI_RESPONSE_ID,
  GEN_AI_RESPONSE_STREAMING,
  GEN_AI_USAGE_TOTAL_TOKENS,
} from '@sentry/conventions/attributes';
import { createRunner } from '../../../runner';
import { getSpanOp, getSpansFromEnvelope } from '../../../spanUtils';

it('traces a streamed interaction read through `toReadableStream()`', async ({ signal }) => {
  const runner = createRunner(__dirname)
    .ignore('event')
    .expect(envelope => {
      const genAiSpans = getSpansFromEnvelope(envelope).filter(span => getSpanOp(span)?.startsWith('gen_ai.'));
      expect(genAiSpans).toHaveLength(1);
      expect(genAiSpans[0]).toMatchObject({
        name: 'chat gemini-2.5-flash',
        status: 'ok',
        attributes: {
          [GEN_AI_RESPONSE_STREAMING]: { value: true, type: 'boolean' },
          [GEN_AI_RESPONSE_ID]: { value: 'interaction-stream123', type: 'string' },
          [GEN_AI_USAGE_TOTAL_TOKENS]: { value: 16, type: 'integer' },
        },
      });
    })
    .start(signal);
  await runner.makeRequest('get', '/');
  await runner.completed();
});
