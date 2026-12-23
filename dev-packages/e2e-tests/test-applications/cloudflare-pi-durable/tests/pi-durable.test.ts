import { expect, test } from '@playwright/test';
import {
  GEN_AI_AGENT_NAME,
  GEN_AI_CONVERSATION_ID,
  GEN_AI_PROVIDER_NAME,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_RESPONSE_FINISH_REASONS,
  GEN_AI_TOOL_CALL_ARGUMENTS,
  GEN_AI_TOOL_CALL_RESULT,
  GEN_AI_TOOL_NAME,
  GEN_AI_USAGE_INPUT_TOKENS,
  GEN_AI_USAGE_OUTPUT_TOKENS,
  SENTRY_ORIGIN,
  SERVER_ADDRESS,
} from '@sentry/conventions/attributes';
import { DB_QUERY, GEN_AI_CHAT, GEN_AI_INVOKE_AGENT, HTTP_CLIENT } from '@sentry/conventions/op';
import { collectStreamedSpans, getSpanOp, waitForError } from '@sentry-internal/test-utils';
import { createEagerConversation, newAgentId, prompt, promptEager, submitPrompt, waitForOperation } from './utils';

const APP = 'cloudflare-pi-durable';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

test('traces a PiHarness prompt as invoke_agent with chat, execute_tool and provider spans', async ({ baseURL }) => {
  // The `invoke_agent` segment of the run ends last. Only this test calls get_weather.
  const spansPromise = collectStreamedSpans(
    APP,
    spansOfTrace =>
      spansOfTrace.some(span => span.is_segment && getSpanOp(span) === GEN_AI_INVOKE_AGENT) &&
      spansOfTrace.some(span => span.attributes[GEN_AI_TOOL_NAME]?.value === 'get_weather'),
  );

  const answer = await prompt(
    baseURL!,
    newAgentId('weather'),
    'What is the weather in Vienna? Use the get_weather tool.',
  );
  expect(answer.status, answer.reason).toBe('done');

  const spans = await spansPromise;
  const agent = spans.find(span => span.is_segment && getSpanOp(span) === GEN_AI_INVOKE_AGENT)!;
  const chats = spans.filter(span => getSpanOp(span) === GEN_AI_CHAT);
  // The manual span of the tool is the one way to pick the call that ran, should the model call twice.
  const manualSpan = spans.find(span => span.name === 'resolve-weather')!;
  const tool = spans.find(span => span.span_id === manualSpan.parent_span_id)!;
  const providerCalls = spans.filter(span => getSpanOp(span) === HTTP_CLIENT);

  expect(agent.attributes[SENTRY_ORIGIN]?.value).toBe('auto.ai.pi_durable');
  // The `agentName` of `PiHarness`.
  expect(agent.name).toBe('invoke_agent weather-assistant');
  expect(agent.attributes[GEN_AI_AGENT_NAME]?.value).toBe('weather-assistant');
  // The provider session id pi-durable keeps with the conversation.
  expect(agent.attributes[GEN_AI_CONVERSATION_ID]?.value).toMatch(UUID);
  // pi-durable keeps its state in the `pi_` tables of `PiHarness`, whose statements start no span.
  expect(spans.filter(span => getSpanOp(span) === DB_QUERY && /\bpi_/.test(String(span.name)))).toEqual([]);
  // pi-ai sends the requests through `@anthropic-ai/sdk`, whose own integration must stay out so
  // each request is reported once.
  expect(spans.filter(span => String(span.attributes[SENTRY_ORIGIN]?.value).startsWith('auto.ai.'))).toEqual(
    spans.filter(span =>
      ['auto.ai.pi_durable', 'auto.ai.pi_ai'].includes(String(span.attributes[SENTRY_ORIGIN]?.value)),
    ),
  );

  // One tool-calling response, then the answer.
  expect(chats.length).toBeGreaterThanOrEqual(2);
  for (const chat of chats) {
    expect(chat.parent_span_id).toBe(agent.span_id);
    expect(chat.attributes[GEN_AI_PROVIDER_NAME]?.value).toBe('openrouter');
    expect(chat.attributes[GEN_AI_REQUEST_MODEL]?.value).toBe('anthropic/claude-haiku-4.5');
    expect(chat.attributes[GEN_AI_CONVERSATION_ID]?.value).toBe(agent.attributes[GEN_AI_CONVERSATION_ID]?.value);
    // pi-durable retries a provider error inside the run; such a request has no usage and no HTTP span
    // of its own to assert on.
    if (chat.status === 'ok') {
      expect(typeof chat.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value).toBe('number');
      expect(typeof chat.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]?.value).toBe('number');
      expect(providerCalls.some(providerCall => providerCall.parent_span_id === chat.span_id)).toBe(true);
    }
  }

  expect(tool.attributes[GEN_AI_TOOL_NAME]?.value).toBe('get_weather');
  expect(tool.parent_span_id).toBe(agent.span_id);
  expect(tool.status).toBe('ok');
  expect(tool.attributes[GEN_AI_TOOL_CALL_ARGUMENTS]?.value).toContain('Vienna');
  expect(tool.attributes[GEN_AI_TOOL_CALL_RESULT]?.value).toContain('21 degrees and sunny in');

  // The provider's HTTP calls nest inside the `chat` span that sent them.
  expect(providerCalls.length).toBeGreaterThan(0);
  for (const providerCall of providerCalls) {
    expect(chats.map(chat => chat.span_id)).toContain(providerCall.parent_span_id);
    expect(providerCall.attributes[SERVER_ADDRESS]?.value).toBe('openrouter.ai');
  }
});

test('reports a throwing tool as an error on its execute_tool span', async ({ baseURL }) => {
  const errorPromise = waitForError(
    APP,
    event => event.exception?.values?.[0]?.value === 'Intentional pi-durable tool failure',
  );
  const spansPromise = collectStreamedSpans(
    APP,
    spansOfTrace =>
      spansOfTrace.some(span => span.is_segment && getSpanOp(span) === GEN_AI_INVOKE_AGENT) &&
      spansOfTrace.some(span => span.attributes[GEN_AI_TOOL_NAME]?.value === 'fail_now'),
  );

  const answer = await prompt(baseURL!, newAgentId('fail'), 'Call the fail_now tool, then tell me what happened.');
  expect(answer.status, answer.reason).toBe('done');

  const [error, spans] = await Promise.all([errorPromise, spansPromise]);
  // The error is reported on the span of the call that threw.
  const tool = spans.find(span => span.span_id === error.contexts?.trace?.span_id)!;

  expect(tool.attributes[GEN_AI_TOOL_NAME]?.value).toBe('fail_now');
  expect(tool.status).toBe('error');
  expect(tool.trace_id).toBe(error.contexts?.trace?.trace_id);
  expect(error.exception?.values?.[0]?.mechanism).toEqual({ type: 'auto.ai.pi_durable', handled: false });
});

test('does not give a subagent the agent name of the PiHarness', async ({ baseURL }) => {
  const spansPromise = collectStreamedSpans(
    APP,
    spansOfTrace =>
      spansOfTrace.some(span => span.is_segment && getSpanOp(span) === GEN_AI_INVOKE_AGENT) &&
      spansOfTrace.some(span => span.attributes[GEN_AI_TOOL_NAME]?.value === 'ask_helper'),
  );

  const answer = await prompt(
    baseURL!,
    newAgentId('helper'),
    'Call the ask_helper tool once with the task "Reply with the word READY.", then reply DONE.',
  );
  expect(answer.status, answer.reason).toBe('done');

  const spans = await spansPromise;
  const tool = spans.find(span => span.attributes[GEN_AI_TOOL_NAME]?.value === 'ask_helper')!;
  const helperRuns = spans.filter(
    span => getSpanOp(span) === GEN_AI_INVOKE_AGENT && span.parent_span_id === tool.span_id,
  );

  // The tool sends two inputs to its helper, and each one is a run.
  expect(helperRuns.map(span => span.name)).toEqual(['invoke_agent', 'invoke_agent']);
});

test('resumes a run after the Durable Object resets during a tool call', async ({ baseURL }) => {
  const agentId = newAgentId('reset');
  const operationId = crypto.randomUUID();
  // The tool span of the reset object never ends, so a finished `crash_once` span can only come
  // from the rerun after the restart.
  const spansPromise = collectStreamedSpans(
    APP,
    spansOfTrace =>
      spansOfTrace.some(span => span.is_segment && getSpanOp(span) === GEN_AI_INVOKE_AGENT) &&
      spansOfTrace.some(span => span.attributes[GEN_AI_TOOL_NAME]?.value === 'crash_once' && span.status === 'ok'),
  );

  // The reset fails the request that submitted the prompt, but pi has stored the input already.
  await submitPrompt(
    baseURL!,
    agentId,
    'Run the crash_once tool for job "nightly", then reply with the word DONE.',
    operationId,
  );
  const answer = await waitForOperation(baseURL!, agentId, operationId);
  expect(answer.status, answer.reason).toBe('done');

  const spans = await spansPromise;
  const agent = spans.find(span => span.is_segment && getSpanOp(span) === GEN_AI_INVOKE_AGENT)!;
  const tool = spans.find(span => span.attributes[GEN_AI_TOOL_NAME]?.value === 'crash_once')!;
  const chats = spans.filter(span => getSpanOp(span) === GEN_AI_CHAT);
  const finalAnswer = chats.find(span => span.attributes[GEN_AI_RESPONSE_FINISH_REASONS]?.value === '["stop"]');

  expect(tool.parent_span_id).toBe(agent.span_id);
  expect(finalAnswer?.parent_span_id).toBe(agent.span_id);
  // The restarted object reads the conversation id from storage, also when the run resumes with a tool call.
  expect(agent.attributes[GEN_AI_CONVERSATION_ID]?.value).toMatch(UUID);
  expect(tool.attributes[GEN_AI_CONVERSATION_ID]?.value).toBe(agent.attributes[GEN_AI_CONVERSATION_ID]?.value);
  // The request that called the tool ran before the reset, so the spans of the run start with the rerun
  // of the tool. A run that never reset would start with that request.
  expect(
    chats
      .filter(chat => chat.parent_span_id === agent.span_id)
      .every(chat => chat.start_timestamp >= tool.start_timestamp),
  ).toBe(true);
});

test('does not give a subagent the agent name of the PiHarness when it resumes after a reset', async ({ baseURL }) => {
  const agentId = newAgentId('helper-reset');
  const operationId = crypto.randomUUID();
  // The helper calls `crash_once`, so a finished span of that tool is from the resumed run of the helper.
  const spansPromise = collectStreamedSpans(APP, spansOfTrace =>
    spansOfTrace.some(
      tool =>
        tool.attributes[GEN_AI_TOOL_NAME]?.value === 'crash_once' &&
        tool.status === 'ok' &&
        spansOfTrace.some(span => span.span_id === tool.parent_span_id),
    ),
  );

  await submitPrompt(
    baseURL!,
    agentId,
    'Call the ask_helper tool once with the task "Run the crash_once tool for job helper.", then reply DONE.',
    operationId,
  );
  const answer = await waitForOperation(baseURL!, agentId, operationId);
  expect(answer.status, answer.reason).toBe('done');

  const spans = await spansPromise;
  const tool = spans.find(span => span.attributes[GEN_AI_TOOL_NAME]?.value === 'crash_once')!;
  const helperRun = spans.find(span => span.span_id === tool.parent_span_id)!;

  expect(getSpanOp(helperRun)).toBe(GEN_AI_INVOKE_AGENT);
  expect(helperRun.name).toBe('invoke_agent');
});

test('traces a Durable Object that opens the Harness in its constructor', async ({ baseURL }) => {
  // The object runs in its own Worker, so its isolate has no earlier handler that initialized the SDK.
  const objectId = newAgentId('eager');
  const conversation = await createEagerConversation(baseURL!, objectId);
  const spansPromise = collectStreamedSpans(APP, spansOfTrace =>
    spansOfTrace.some(
      span =>
        span.is_segment &&
        getSpanOp(span) === GEN_AI_INVOKE_AGENT &&
        span.attributes[GEN_AI_CONVERSATION_ID]?.value === conversation.sessionId,
    ),
  );

  const answer = await promptEager(baseURL!, objectId, conversation.id, 'Reply with the word DONE.');
  expect(answer.status, answer.reason).toBe('done');

  const spans = await spansPromise;
  const agent = spans.find(span => span.is_segment && getSpanOp(span) === GEN_AI_INVOKE_AGENT)!;
  const chats = spans.filter(span => getSpanOp(span) === GEN_AI_CHAT);

  expect(agent.attributes[SENTRY_ORIGIN]?.value).toBe('auto.ai.pi_durable');
  expect(chats.length).toBeGreaterThan(0);
  for (const chat of chats) {
    expect(chat.parent_span_id).toBe(agent.span_id);
  }
});
