import { expect, test } from '@playwright/test';
import {
  GEN_AI_CONVERSATION_ID,
  GEN_AI_INPUT_MESSAGES,
  GEN_AI_OPERATION_NAME,
  GEN_AI_OUTPUT_MESSAGES,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_SYSTEM_INSTRUCTIONS,
  GEN_AI_TOOL_CALL_ARGUMENTS,
  GEN_AI_TOOL_CALL_RESULT,
  GEN_AI_TOOL_DEFINITIONS,
  GEN_AI_TOOL_NAME,
  GEN_AI_USAGE_INPUT_TOKENS,
  GEN_AI_USAGE_OUTPUT_TOKENS,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import {
  GEN_AI_DECIDE,
  GEN_AI_EXECUTE_TOOL,
  GEN_AI_GENERATE_CONTENT,
  GEN_AI_INVOKE_AGENT,
} from '@sentry/conventions/op';
import { collectStreamedSpans, getSpanOp, waitForError } from '@sentry-internal/test-utils';
import { HAS_EVE_DECISION_EVENTS, IS_EVE_0X, runAgentTurn, runApprovedAgentTurn } from './utils';

const APP = 'node-eve';

// eve serves one agent turn across two request contexts — the session API
// request (`POST /eve/v1/session`) and the internal durable-workflow request
// (`POST /.well-known/workflow/v1/flow`) — so the captured server path can be
// either one, depending on eve's workflow scheduling.
const EVE_AGENT_PATH = /(\/eve\/v1\/session|\/\.well-known\/workflow\/v1\/flow)/;

// The agent turn is served by a POST to one of eve's two agent paths. Requiring
// POST keeps the GET spans (health, the event stream) out even though
// EVE_AGENT_PATH also matches the stream path.
const isAgentServerSpan = (span: { attributes?: Record<string, { value?: unknown }> }): boolean =>
  getSpanOp(span) === 'http.server' &&
  span.attributes?.['http.request.method']?.value === 'POST' &&
  EVE_AGENT_PATH.test(String(span.attributes?.['url.path']?.value ?? ''));

test('captures Vercel AI agent spans (invoke_agent, generate_content, execute_tool) for an eve turn', async ({
  baseURL,
}) => {
  // The gen_ai spans and the agent http.server span share one trace, but the
  // still-open invoke_agent parent flushes on a timer in a separate envelope
  // from its completed children. `collectStreamedSpans` accumulates a trace's
  // spans across envelopes (unlike `waitForStreamedSpans`, which sees one
  // envelope at a time), so we wait until the whole trace has arrived.
  const traceSpansPromise = collectStreamedSpans(
    APP,
    spansOfTrace =>
      ['gen_ai.invoke_agent', 'gen_ai.generate_content', 'gen_ai.execute_tool', 'gen_ai.tool.manual'].every(op =>
        spansOfTrace.some(span => getSpanOp(span) === op),
      ) && spansOfTrace.some(isAgentServerSpan),
  );

  const sessionId = await runAgentTurn(baseURL!, 'What is the weather in Paris?');

  const traceSpans = await traceSpansPromise;

  const invokeAgent = traceSpans.find(span => getSpanOp(span) === 'gen_ai.invoke_agent');
  const generateContent = traceSpans.find(span => getSpanOp(span) === 'gen_ai.generate_content');
  const executeTool = traceSpans.find(span => getSpanOp(span) === 'gen_ai.execute_tool');

  expect(invokeAgent?.attributes?.['sentry.origin']?.value).toBe('auto.ai.vercelai');
  expect(invokeAgent?.attributes?.['gen_ai.operation.name']?.value).toBe('invoke_agent');
  expect(invokeAgent?.attributes?.['gen_ai.request.model']?.value).toBe('openai/gpt-4o-mini');
  expect(invokeAgent?.attributes?.['gen_ai.provider.name']?.value).toBe('openrouter');
  expect(typeof invokeAgent?.attributes?.['gen_ai.usage.input_tokens']?.value).toBe('number');
  expect(typeof invokeAgent?.attributes?.['gen_ai.usage.output_tokens']?.value).toBe('number');
  expect(typeof invokeAgent?.attributes?.['gen_ai.usage.total_tokens']?.value).toBe('number');

  expect(generateContent?.attributes?.['gen_ai.operation.name']?.value).toBe('generate_content');
  expect(generateContent?.attributes?.['gen_ai.request.model']?.value).toBe('openai/gpt-4o-mini');

  expect(executeTool?.attributes?.['gen_ai.operation.name']?.value).toBe('execute_tool');
  expect(executeTool?.attributes?.['gen_ai.tool.name']?.value).toBe('get_weather');

  // `get_weather` wraps its work in a manual `Sentry.startSpan`. Because eve runs
  // the tool while the SDK's `execute_tool` span is active, that user span nests
  // directly under it — this is the manual-instrumentation-inside-a-tool case.
  const manualSpan = traceSpans.find(span => getSpanOp(span) === 'gen_ai.tool.manual');
  expect(manualSpan?.name).toBe('resolve-weather');
  expect(manualSpan?.attributes?.['weather.city']?.value).toBe('Paris');
  expect(manualSpan?.is_segment).toBe(false);
  expect(manualSpan?.trace_id).toBe(executeTool?.trace_id);
  expect(manualSpan?.parent_span_id).toBe(executeTool?.span_id);

  // `Sentry.eveInstrumentation()` (see `agent/instrumentation/sentry.ts`) sets the eve session id as
  // the conversation id on each turn, so every gen_ai span in the turn is tagged with it — that is
  // what links a multi-turn session (each turn is its own trace) into one Sentry conversation.
  expect(sessionId).toBeTruthy();
  for (const span of [invokeAgent, generateContent, executeTool]) {
    expect(span?.attributes?.['gen_ai.conversation.id']?.value).toBe(sessionId);
  }

  // The agent turn is captured as an http.server span on one of eve's two agent
  // request paths (the other http.server spans — health and the event stream —
  // are not in this trace).
  const agentServerSpans = traceSpans.filter(isAgentServerSpan);
  expect(agentServerSpans.length).toBeGreaterThanOrEqual(1);

  for (const span of agentServerSpans) {
    expect(span).toMatchObject({
      // no parametrization available, so the server span name is just the method
      name: 'POST',
      attributes: {
        'sentry.origin': { value: 'auto.http.http_server', type: 'string' },
        'sentry.op': { value: 'http.server', type: 'string' },
        'sentry.segment.name.source': { value: 'url', type: 'string' },
        'sentry.kind': { value: 'server', type: 'string' },
        'url.path': { value: expect.stringMatching(EVE_AGENT_PATH), type: 'string' },
        'http.request.method': { value: 'POST', type: 'string' },
      },
    });
  }
});

// Without an `otel()` policy, eve >= 1.14 strips content from `ai`'s channel but sends it to Sentry's provider, so only
// Sentry's `dataCollection.genAI` (`SENTRY_GENAI_CONTENT=off`) turns it off. eve 0.x ignores the trace policy and
// withholds content in production.
const genAIContentOff = process.env.SENTRY_GENAI_CONTENT === 'off';
const expectContent = !genAIContentOff && !IS_EVE_0X;
const expectNoContent = genAIContentOff || (IS_EVE_0X && process.env.TEST_ENV === 'production');

async function runWeatherTurn(baseURL: string) {
  const traceSpansPromise = collectStreamedSpans(APP, spansOfTrace =>
    [GEN_AI_INVOKE_AGENT, GEN_AI_GENERATE_CONTENT, GEN_AI_EXECUTE_TOOL].every(op =>
      spansOfTrace.some(span => getSpanOp(span) === op),
    ),
  );
  await runAgentTurn(baseURL, 'What is the weather in Paris?');
  const traceSpans = await traceSpansPromise;

  return {
    invokeAgent: traceSpans.find(span => getSpanOp(span) === GEN_AI_INVOKE_AGENT),
    generateContent: traceSpans.find(span => getSpanOp(span) === GEN_AI_GENERATE_CONTENT),
    executeTool: traceSpans.find(span => getSpanOp(span) === GEN_AI_EXECUTE_TOOL),
  };
}

test('records input and output messages and tool data when content is allowed', async ({ baseURL }) => {
  test.skip(!expectContent, 'needs gen_ai content');

  const { invokeAgent, generateContent, executeTool } = await runWeatherTurn(baseURL!);

  expect(invokeAgent?.attributes?.[GEN_AI_INPUT_MESSAGES]?.value).toContain('What is the weather in Paris?');
  expect(String(invokeAgent?.attributes?.[GEN_AI_OUTPUT_MESSAGES]?.value ?? '')).not.toBe('');
  expect(generateContent?.attributes?.[GEN_AI_INPUT_MESSAGES]?.value).toContain('What is the weather in Paris?');
  expect(generateContent?.attributes?.[GEN_AI_SYSTEM_INSTRUCTIONS]?.value).toContain('get_weather');
  expect(generateContent?.attributes?.[GEN_AI_TOOL_DEFINITIONS]?.value).toContain('get_weather');
  expect(String(generateContent?.attributes?.[GEN_AI_OUTPUT_MESSAGES]?.value ?? '')).not.toBe('');
  expect(executeTool?.attributes?.[GEN_AI_TOOL_CALL_ARGUMENTS]?.value).toContain('Paris');
  // The tool returns `{ city, condition: 'Sunny', temperatureC: 22 }`.
  expect(executeTool?.attributes?.[GEN_AI_TOOL_CALL_RESULT]?.value).toContain('Sunny');
});

test('records tool data for a call that ran after a person approved it', async ({ baseURL }) => {
  test.skip(!expectContent, 'needs gen_ai content');

  const findRefund = (spans: StreamedSpan[]): StreamedSpan | undefined =>
    spans.find(
      span => getSpanOp(span) === GEN_AI_EXECUTE_TOOL && span.attributes?.[GEN_AI_TOOL_NAME]?.value === 'issue_refund',
    );
  const traceSpansPromise = collectStreamedSpans(APP, spansOfTrace => !!findRefund(spansOfTrace));

  await runApprovedAgentTurn(baseURL!, 'Refund order A17.');

  const refund = findRefund(await traceSpansPromise);

  expect(refund?.attributes?.[GEN_AI_TOOL_CALL_ARGUMENTS]?.value).toBe('{"orderId":"A17"}');
  expect(refund?.attributes?.[GEN_AI_TOOL_CALL_RESULT]?.value).toBe('{"orderId":"A17","refund":"issued"}');
});

test('records usage but no messages when content is not allowed', async ({ baseURL }) => {
  test.skip(!expectNoContent, 'only without content');

  const { invokeAgent } = await runWeatherTurn(baseURL!);

  // `ai` >= 7.0.163 strips inputs and withholds results for calls with `recordInputs`/`recordOutputs: false`.
  expect(invokeAgent?.attributes?.[GEN_AI_INPUT_MESSAGES]).toBeUndefined();
  expect(invokeAgent?.attributes?.[GEN_AI_OUTPUT_MESSAGES]).toBeUndefined();
  expect(typeof invokeAgent?.attributes?.[GEN_AI_USAGE_INPUT_TOKENS]?.value).toBe('number');
});

test('captures errors thrown inside an eve tool', async ({ baseURL }) => {
  const errorPromise = waitForError(
    APP,
    event => event.exception?.values?.[0]?.value?.includes('Intentional eve tool failure') ?? false,
  );

  await runAgentTurn(baseURL!, 'Please call the tool that triggers a failure now.');

  const error = await errorPromise;

  expect(error).toMatchObject({
    exception: {
      values: [
        {
          type: 'Error',
          value: expect.stringContaining('Intentional eve tool failure'),
          mechanism: {
            type: 'auto.ai.vercelai',
            handled: false,
          },
        },
      ],
    },
    // The tool runs inside eve's durable workflow, so the error is attributed to
    // either the session request or the internal workflow request.
    transaction: expect.stringMatching(EVE_AGENT_PATH),
  });
});

type StreamedSpan = Parameters<typeof getSpanOp>[0];

/** The decide span a given tool started, once both have arrived. */
function findDecideUnderTool(spans: StreamedSpan[], toolName: string): StreamedSpan | undefined {
  return spans.find(
    decide =>
      getSpanOp(decide) === GEN_AI_DECIDE &&
      spans.some(
        tool => tool.span_id === decide.parent_span_id && tool.attributes?.[GEN_AI_TOOL_NAME]?.value === toolName,
      ),
  );
}

test('captures a gen_ai.decide span for a Jev call inside an eve tool', async ({ baseURL }) => {
  // `ai` keeps no usage or input on decide spans for calls with recording off.
  test.skip(genAIContentOff, 'needs gen_ai content');

  const traceSpansPromise = collectStreamedSpans(
    APP,
    spansOfTrace => !!findDecideUnderTool(spansOfTrace, 'classify_ticket'),
  );

  const sessionId = await runAgentTurn(
    baseURL!,
    'Classify this ticket: I cannot log in, and I also want a refund for last month.',
  );

  const traceSpans = await traceSpansPromise;

  const decide = findDecideUnderTool(traceSpans, 'classify_ticket');
  const parent = traceSpans.find(span => span.span_id === decide?.parent_span_id);

  expect(decide?.name).toBe('decide typesafe-ai/jev');
  expect(decide?.status).toBe('ok');
  expect(decide?.attributes?.[SENTRY_ORIGIN]?.value).toBe('auto.ai.vercelai');
  expect(decide?.attributes?.[GEN_AI_OPERATION_NAME]?.value).toBe('decide');
  expect(decide?.attributes?.[GEN_AI_REQUEST_MODEL]?.value).toBe('typesafe-ai/jev');
  expect(decide?.attributes?.[GEN_AI_USAGE_INPUT_TOKENS]?.value).toBe(275);
  expect(decide?.attributes?.[GEN_AI_USAGE_OUTPUT_TOKENS]?.value).toBe(20);
  // The questions are fixed in the tool, unlike the ticket text the model passes.
  expect(decide?.attributes?.[GEN_AI_INPUT_MESSAGES]?.value).toContain('Is a refund requested?');
  expect(decide?.attributes?.[GEN_AI_OUTPUT_MESSAGES]?.value).toContain('billing');
  expect(decide?.attributes?.[GEN_AI_CONVERSATION_ID]?.value).toBe(sessionId);

  expect(getSpanOp(parent!)).toBe(GEN_AI_EXECUTE_TOOL);
  expect(parent?.attributes?.[GEN_AI_TOOL_NAME]?.value).toBe('classify_ticket');
});

test("records eve's own decide() from its decision events", async ({ baseURL }) => {
  test.skip(genAIContentOff || !HAS_EVE_DECISION_EVENTS, 'needs gen_ai content and eve >= 1.15');

  const traceSpansPromise = collectStreamedSpans(
    APP,
    spansOfTrace => !!findDecideUnderTool(spansOfTrace, 'triage_ticket'),
  );

  await runAgentTurn(baseURL!, 'Triage this ticket: the checkout page is down for every customer.');

  const traceSpans = await traceSpansPromise;

  const decide = findDecideUnderTool(traceSpans, 'triage_ticket');
  const parent = traceSpans.find(span => span.span_id === decide?.parent_span_id);

  expect(decide?.name).toBe('decide typesafe-ai/jev');
  expect(decide?.attributes?.[SENTRY_ORIGIN]?.value).toBe('auto.ai.vercelai');
  expect(decide?.attributes?.[GEN_AI_USAGE_INPUT_TOKENS]?.value).toBe(120);
  expect(decide?.attributes?.[GEN_AI_USAGE_OUTPUT_TOKENS]?.value).toBe(8);
  expect(decide?.attributes?.[GEN_AI_INPUT_MESSAGES]?.value).toContain('Is this ticket urgent?');
  expect(decide?.attributes?.[GEN_AI_OUTPUT_MESSAGES]?.value).toContain('urgent');

  expect(getSpanOp(parent!)).toBe(GEN_AI_EXECUTE_TOOL);
  expect(parent?.attributes?.[GEN_AI_TOOL_NAME]?.value).toBe('triage_ticket');
});
