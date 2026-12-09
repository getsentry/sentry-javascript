import { expect, test } from '@playwright/test';
import { collectStreamedSpans, getSpanOp, waitForError } from '@sentry-internal/test-utils';
import { newInstanceId, runAgentTurn } from './utils';

const APP = 'node-flue-3';

// The provider session id that pi-durable stores with each conversation, a UUIDv7.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type SpanLike = { attributes?: Record<string, { value?: unknown }> };

// Anchored on the tool the test drives, so a leftover trace from another test cannot satisfy it.
const usedTool = (toolName: string) => (spansOfTrace: SpanLike[]) =>
  spansOfTrace.some(span => span.attributes?.['gen_ai.tool.name']?.value === toolName);

test('captures the invoke_agent / chat / execute_tool hierarchy of a Flue 3 run', async ({ baseURL }) => {
  // The trace flushes across several envelopes, so accumulate it rather than asserting on one.
  const spansPromise = collectStreamedSpans(
    APP,
    spansOfTrace =>
      usedTool('get_weather')(spansOfTrace) && spansOfTrace.some(span => getSpanOp(span) === 'gen_ai.invoke_agent'),
  );

  await runAgentTurn(baseURL!, 'hello', newInstanceId('weather'), 'What is the weather in Paris?');

  const spans = await spansPromise;
  const invokeAgent = spans.find(span => getSpanOp(span) === 'gen_ai.invoke_agent');
  const chat = spans.find(span => getSpanOp(span) === 'gen_ai.chat');
  const executeTool = spans.find(span => getSpanOp(span) === 'gen_ai.execute_tool');

  // Flue 3 runs on pi-durable, whose integration creates the spans with the Flue origin.
  expect(invokeAgent?.name).toBe('invoke_agent Hello');
  expect(invokeAgent?.attributes?.['sentry.origin']?.value).toBe('auto.ai.flue');
  expect(invokeAgent?.attributes?.['gen_ai.agent.name']?.value).toBe('Hello');
  const conversationId = invokeAgent?.attributes?.['gen_ai.conversation.id']?.value;
  expect(conversationId).toMatch(UUID);

  expect(chat?.attributes?.['sentry.origin']?.value).toBe('auto.ai.pi_ai');
  expect(chat?.attributes?.['gen_ai.provider.name']?.value).toBe('openrouter');
  expect(chat?.attributes?.['gen_ai.conversation.id']?.value).toBe(conversationId);
  expect(typeof chat?.attributes?.['gen_ai.usage.input_tokens']?.value).toBe('number');
  expect(chat?.parent_span_id).toBe(invokeAgent?.span_id);

  expect(executeTool?.attributes?.['gen_ai.tool.name']?.value).toBe('get_weather');
  expect(executeTool?.attributes?.['sentry.origin']?.value).toBe('auto.ai.flue');
  expect(executeTool?.parent_span_id).toBe(invokeAgent?.span_id);
});

test('captures an error thrown inside a Flue 3 tool and marks its span errored', async ({ baseURL }) => {
  const errorPromise = waitForError(
    APP,
    event => event.exception?.values?.[0]?.value === 'Intentional flue tool failure',
  );
  const spansPromise = collectStreamedSpans(APP, usedTool('fail_now'));

  await runAgentTurn(baseURL!, 'hello', newInstanceId('failure'), 'Please call fail_now to trigger a failure.');

  const error = await errorPromise;
  const spans = await spansPromise;
  const executeTool = spans.find(span => span.attributes?.['gen_ai.tool.name']?.value === 'fail_now');
  expect(executeTool?.status).toBe('error');
  expect(error.contexts?.trace?.span_id).toBe(executeTool?.span_id);
});

test('captures a background failure that Flue reports', async ({ baseURL }) => {
  // Flue wraps the error of the hook and keeps it as the cause.
  const errorPromise = waitForError(APP, event =>
    event.exception?.values?.some(exception => exception.value === 'Intentional flue hook failure'),
  );

  await runAgentTurn(baseURL!, 'reporter', newInstanceId('report'), 'Say hello.');

  const error = await errorPromise;
  const reported = error.exception?.values?.at(-1);
  expect(reported?.value).toContain('useResponseFinish');
  // Flue always passes an `onReport` handler to pi-durable.
  expect(reported?.mechanism).toMatchObject({ type: 'auto.ai.flue', handled: true });
  expect(reported?.stacktrace?.frames?.length).toBeGreaterThan(0);
});
