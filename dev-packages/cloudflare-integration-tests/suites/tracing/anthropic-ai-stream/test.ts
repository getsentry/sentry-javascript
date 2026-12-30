import { expect, it } from 'vitest';
import {
  GEN_AI_RESPONSE_FINISH_REASONS,
  GEN_AI_RESPONSE_ID,
  GEN_AI_RESPONSE_STREAMING,
  GEN_AI_USAGE_TOTAL_TOKENS,
} from '@sentry/conventions/attributes';
import { createRunner } from '../../../runner';
import { getSpanOp } from '../../../spanUtils';

it('traces a streamed message read through `toReadableStream()`', async ({ signal }) => {
  const runner = createRunner(__dirname).start(signal);
  // The body is read after the handler returned, so each span is sent in its own envelope, in any order.
  const spansPromise = runner.collectStreamedSpans(
    spans => spans.some(span => span.is_segment) && spans.some(span => getSpanOp(span)?.startsWith('gen_ai.')),
  );

  await runner.makeRequest('get', '/');

  const genAiSpans = (await spansPromise).filter(span => getSpanOp(span)?.startsWith('gen_ai.'));
  expect(genAiSpans).toHaveLength(1);
  expect(genAiSpans[0]).toMatchObject({
    name: 'chat claude-3-haiku-20240307',
    status: 'ok',
    attributes: {
      [GEN_AI_RESPONSE_STREAMING]: { value: true, type: 'boolean' },
      [GEN_AI_RESPONSE_ID]: { value: 'msg_stream123', type: 'string' },
      [GEN_AI_RESPONSE_FINISH_REASONS]: { value: '["end_turn"]', type: 'string' },
      [GEN_AI_USAGE_TOTAL_TOKENS]: { value: 11, type: 'integer' },
    },
  });
});
