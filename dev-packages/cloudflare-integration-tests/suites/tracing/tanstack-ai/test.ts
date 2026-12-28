import { GEN_AI_CONVERSATION_ID, SENTRY_ORIGIN } from '@sentry/conventions/attributes';
import { GEN_AI_CHAT, GEN_AI_INVOKE_AGENT } from '@sentry/conventions/op';
import { expect, it } from 'vitest';
import { createRunner } from '../../../runner';
import { getSpanOp, getSpansFromEnvelope } from '../../../spanUtils';

it('records chat() calls by default when the worker is built with the Vite plugin', async ({ signal }) => {
  const runner = createRunner(__dirname)
    .ignore('event')
    .expect(envelope => {
      const spans = getSpansFromEnvelope(envelope).filter(
        span => span.attributes[GEN_AI_CONVERSATION_ID]?.value === 'thread-cloudflare',
      );
      const agent = spans.find(span => getSpanOp(span) === GEN_AI_INVOKE_AGENT);
      const chats = spans.filter(span => getSpanOp(span) === GEN_AI_CHAT);

      expect(agent?.attributes[SENTRY_ORIGIN]).toEqual({ value: 'auto.ai.tanstack_ai', type: 'string' });
      expect(chats).toHaveLength(1);
      expect(chats[0]!.parent_span_id).toBe(agent!.span_id);
    })
    .start(signal);
  await runner.makeRequest('get', '/');
  await runner.completed();
});
