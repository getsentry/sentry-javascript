import { expect, test } from '@playwright/test';
import { getSpanOp, waitForStreamedSpan } from '@sentry-internal/test-utils';

// The Node integration tests cover the spans in detail. This checks that they also arrive when Next.js bundles `ai`.
test('Instruments a bundled Vercel AI SDK', async ({ baseURL }) => {
  const agentSpanPromise = waitForStreamedSpan('nextjs-16', span => getSpanOp(span) === 'gen_ai.invoke_agent');
  const generateSpanPromise = waitForStreamedSpan('nextjs-16', span => getSpanOp(span) === 'gen_ai.generate_content');

  const response = await fetch(`${baseURL}/api/vercel-ai`);
  expect(await response.json()).toEqual({ text: 'Paris' });

  const agentSpan = await agentSpanPromise;
  expect(agentSpan.attributes['sentry.origin']?.value).toBe('auto.ai.vercelai');

  const generateSpan = await generateSpanPromise;
  expect(generateSpan.parent_span_id).toBe(agentSpan.span_id);
  expect(generateSpan.attributes['gen_ai.request.model']?.value).toBe('mock-model-id');
  expect(generateSpan.attributes['gen_ai.usage.input_tokens']?.value).toBe(10);
  expect(generateSpan.attributes['gen_ai.usage.output_tokens']?.value).toBe(20);
});
