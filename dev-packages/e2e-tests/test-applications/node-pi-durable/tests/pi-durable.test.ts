import { expect, test } from '@playwright/test';
import {
  GEN_AI_CONVERSATION_ID,
  GEN_AI_COST_TOTAL_TOKENS,
  GEN_AI_INPUT_MESSAGES,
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
import { GEN_AI_CHAT, GEN_AI_INVOKE_AGENT, HTTP_CLIENT, HTTP_SERVER } from '@sentry/conventions/op';
import { collectStreamedSpans, getSpanOp, waitForError } from '@sentry-internal/test-utils';
import { createConversation, RUN_CONTINUES_SUBMITTER_TRACE, sendMessage } from './utils';

const APP = 'node-pi-durable';

test('traces a run as invoke_agent with chat, execute_tool and provider spans', async ({ baseURL }) => {
  const { id: conversationId, sessionId } = await createConversation(baseURL!);
  // The `invoke_agent` segment of the run ends last.
  const spansPromise = collectStreamedSpans(
    APP,
    spansOfTrace =>
      spansOfTrace.some(span => span.is_segment && span.attributes[GEN_AI_CONVERSATION_ID]?.value === sessionId) &&
      spansOfTrace.some(span => span.attributes[GEN_AI_TOOL_NAME]?.value === 'get_weather'),
  );

  const settled = await sendMessage(
    baseURL!,
    conversationId,
    'What is the weather in Vienna? Use the get_weather tool.',
  );
  expect(settled.status, settled.detail).toBe('done');

  const spans = await spansPromise;
  const agent = spans.find(span => span.is_segment && getSpanOp(span) === GEN_AI_INVOKE_AGENT)!;
  const chats = spans.filter(span => getSpanOp(span) === GEN_AI_CHAT);
  // The manual span of the tool is the one way to pick the call that ran, should the model call twice.
  const manualSpan = spans.find(span => span.name === 'resolve-weather')!;
  const tool = spans.find(span => span.span_id === manualSpan.parent_span_id)!;
  const providerCalls = spans.filter(span => getSpanOp(span) === HTTP_CLIENT);

  expect(agent.attributes[SENTRY_ORIGIN]?.value).toBe('auto.ai.pi_durable');
  const request = spans.find(span => getSpanOp(span) === HTTP_SERVER);
  if (RUN_CONTINUES_SUBMITTER_TRACE) {
    expect(agent.parent_span_id).toBe(request?.span_id);
  } else {
    // The scheduler runs the work later, so the request that submitted the input is a trace of its own.
    expect(request).toBeUndefined();
  }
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
    expect(chat.attributes[SENTRY_ORIGIN]?.value).toBe('auto.ai.pi_ai');
    expect(chat.attributes[GEN_AI_PROVIDER_NAME]?.value).toBe('openrouter');
    expect(chat.attributes[GEN_AI_REQUEST_MODEL]?.value).toBe('anthropic/claude-haiku-4.5');
    // pi-durable retries a provider error inside the run; such a request has no usage and no HTTP span
    // of its own to assert on.
    if (chat.status === 'ok') {
      expect(typeof chat.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value).toBe('number');
      expect(typeof chat.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]?.value).toBe('number');
      expect(typeof chat.attributes[GEN_AI_COST_TOTAL_TOKENS]?.value).toBe('number');
      expect(providerCalls.some(providerCall => providerCall.parent_span_id === chat.span_id)).toBe(true);
    }
  }

  // The request after the tool round carries the tool call and its result in the conventions shape.
  const answerInput = JSON.parse(
    String(
      chats.find(chat => chat.attributes[GEN_AI_RESPONSE_FINISH_REASONS]?.value === '["stop"]')!.attributes[
        GEN_AI_INPUT_MESSAGES
      ]?.value,
    ),
  ) as { role: string; parts: { type: string }[] }[];
  expect(answerInput.map(message => message.role)).toContain('tool');
  expect(answerInput.flatMap(message => message.parts.map(part => part.type))).toEqual(
    expect.arrayContaining(['tool_call', 'tool_call_response']),
  );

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
  const { id: conversationId, sessionId } = await createConversation(baseURL!);
  const errorPromise = waitForError(
    APP,
    event => event.exception?.values?.[0]?.value === 'Intentional pi-durable tool failure',
  );
  const spansPromise = collectStreamedSpans(
    APP,
    spansOfTrace =>
      spansOfTrace.some(span => span.is_segment && span.attributes[GEN_AI_CONVERSATION_ID]?.value === sessionId) &&
      spansOfTrace.some(span => span.attributes[GEN_AI_TOOL_NAME]?.value === 'fail_now'),
  );

  const settled = await sendMessage(baseURL!, conversationId, 'Call the fail_now tool, then tell me what happened.');
  expect(settled.status, settled.detail).toBe('done');

  const [error, spans] = await Promise.all([errorPromise, spansPromise]);
  // The error is reported on the span of the call that threw.
  const tool = spans.find(span => span.span_id === error.contexts?.trace?.span_id)!;

  expect(tool.attributes[GEN_AI_TOOL_NAME]?.value).toBe('fail_now');
  expect(tool.status).toBe('error');
  expect(tool.trace_id).toBe(error.contexts?.trace?.trace_id);
  expect(error.exception?.values?.[0]?.mechanism).toEqual({ type: 'auto.ai.pi_durable', handled: false });
});

test('nests a subagent run under the tool call that delegated to it', async ({ baseURL }) => {
  const { id: conversationId, sessionId } = await createConversation(baseURL!);
  const spansPromise = collectStreamedSpans(
    APP,
    spansOfTrace =>
      spansOfTrace.some(span => span.is_segment && span.attributes[GEN_AI_CONVERSATION_ID]?.value === sessionId) &&
      spansOfTrace.some(span => !span.is_segment && getSpanOp(span) === GEN_AI_INVOKE_AGENT),
  );

  const settled = await sendMessage(
    baseURL!,
    conversationId,
    'Use the delegate tool to ask a subagent: "What is 2 + 2? Reply with only the number." Then reply with its answer.',
  );
  expect(settled.status, settled.detail).toBe('done');

  const spans = await spansPromise;
  const agent = spans.find(span => span.is_segment && getSpanOp(span) === GEN_AI_INVOKE_AGENT)!;
  const delegate = spans.find(span => span.attributes[GEN_AI_TOOL_NAME]?.value === 'delegate')!;
  const subagent = spans.find(span => !span.is_segment && getSpanOp(span) === GEN_AI_INVOKE_AGENT)!;
  const subagentChat = spans.find(span => getSpanOp(span) === GEN_AI_CHAT && span.parent_span_id === subagent.span_id);

  expect(delegate.parent_span_id).toBe(agent.span_id);
  expect(subagent.parent_span_id).toBe(delegate.span_id);
  expect(subagentChat).toBeDefined();

  // The subagent has a conversation of its own.
  expect(subagent.attributes[GEN_AI_CONVERSATION_ID]?.value).toEqual(expect.any(String));
  expect(subagent.attributes[GEN_AI_CONVERSATION_ID]?.value).not.toBe(sessionId);
});

test('resumes a run after the server crashes during a tool call', async ({ baseURL }) => {
  const { id: conversationId, sessionId } = await createConversation(baseURL!);
  // The tool span of the crashed process never ends, so a finished `crash_once` span can only come
  // from the rerun in the restarted server.
  const spansPromise = collectStreamedSpans(
    APP,
    spansOfTrace =>
      spansOfTrace.some(span => span.is_segment && span.attributes[GEN_AI_CONVERSATION_ID]?.value === sessionId) &&
      spansOfTrace.some(span => span.attributes[GEN_AI_TOOL_NAME]?.value === 'crash_once' && span.status === 'ok'),
  );

  const settled = await sendMessage(
    baseURL!,
    conversationId,
    'Run the crash_once tool for job "nightly", then reply with the word DONE.',
  );
  expect(settled.status, settled.detail).toBe('done');

  const spans = await spansPromise;
  const agent = spans.find(span => span.is_segment && getSpanOp(span) === GEN_AI_INVOKE_AGENT)!;
  const tool = spans.find(span => span.attributes[GEN_AI_TOOL_NAME]?.value === 'crash_once')!;
  const chats = spans.filter(span => getSpanOp(span) === GEN_AI_CHAT);
  const answer = chats.find(span => span.attributes[GEN_AI_RESPONSE_FINISH_REASONS]?.value === '["stop"]');

  expect(tool.parent_span_id).toBe(agent.span_id);
  expect(answer?.parent_span_id).toBe(agent.span_id);
  // The restarted process reads the conversation id from storage, also when the run resumes with a tool call.
  expect(tool.attributes[GEN_AI_CONVERSATION_ID]?.value).toBe(sessionId);
  // The request that called the tool ran in the crashed process, so the spans of the run start with the
  // rerun of the tool. A run that never crashed would start with that request.
  expect(
    chats
      .filter(chat => chat.parent_span_id === agent.span_id)
      .every(chat => chat.start_timestamp >= tool.start_timestamp),
  ).toBe(true);
});
