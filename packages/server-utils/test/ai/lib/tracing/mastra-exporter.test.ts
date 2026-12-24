import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ERROR_TYPE,
  GEN_AI_AGENT_NAME,
  GEN_AI_CONVERSATION_ID,
  GEN_AI_COST_TOTAL_TOKENS,
  GEN_AI_INPUT_MESSAGES,
  GEN_AI_OPERATION_NAME,
  GEN_AI_OUTPUT_MESSAGES,
  GEN_AI_PIPELINE_NAME,
  GEN_AI_PROVIDER_NAME,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_REQUEST_STOP_SEQUENCES,
  GEN_AI_RESPONSE_MODEL,
  GEN_AI_RESPONSE_TEXT,
  GEN_AI_RESPONSE_TOOL_CALLS,
  GEN_AI_SYSTEM_INSTRUCTIONS,
  GEN_AI_TOOL_CALL_ARGUMENTS,
  GEN_AI_TOOL_NAME,
  GEN_AI_USAGE_CACHE_CREATION_INPUT_TOKENS,
  GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS,
  GEN_AI_USAGE_INPUT_TOKENS,
  GEN_AI_USAGE_OUTPUT_TOKENS,
  GEN_AI_USAGE_REASONING_OUTPUT_TOKENS,
  GEN_AI_USAGE_TOTAL_TOKENS,
  SENTRY_OP,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import {
  GEN_AI_CHAT,
  GEN_AI_DECIDE,
  GEN_AI_EMBEDDINGS,
  GEN_AI_EXECUTE_TOOL,
  GEN_AI_INVOKE_AGENT,
} from '@sentry/conventions/op';
import type { Span } from '@sentry/core';
import {
  _INTERNAL_clearAiProviderSkips,
  _INTERNAL_shouldSkipAiProviderWrapping,
  conversationIdIntegration,
  getClient,
  getMainCarrier,
  setConversationId,
  setCurrentClient,
  spanToStaticSpanJSON,
} from '@sentry/core';
import { SentryMastraExporter } from '../../../../src/ai/mastra';
import type { ClassifierEvaluationCall } from '../../../../src/ai/mastra/classifier-evaluation';
import { setStartingClassifierEvaluation } from '../../../../src/ai/mastra/classifier-evaluation';
import type { MastraExportedSpan, MastraSpanType, MastraTracingEvent } from '../../../../src/ai/mastra/types';
import { OPENAI_INTEGRATION_NAME } from '../../../../src/ai/openai/constants';
import { getDefaultTestClientOptions, TestClient } from '../../../mocks/client';

const REPORTED_COST = { estimatedCost: 0.0123, costUnit: 'USD', costMetadata: { source: 'provider_reported' } };

function makeSpan(overrides: Partial<MastraExportedSpan> = {}): MastraExportedSpan {
  return {
    id: 'span-1',
    name: 'agent run',
    type: 'agent_run',
    startTime: new Date('2026-01-01T00:00:00Z'),
    endTime: new Date('2026-01-01T00:00:01Z'),
    ...overrides,
  };
}

function started(span: MastraExportedSpan): MastraTracingEvent {
  return { type: 'span_started', exportedSpan: span };
}

function ended(span: MastraExportedSpan): MastraTracingEvent {
  return { type: 'span_ended', exportedSpan: span };
}

describe('SentryMastraExporter', () => {
  let endedSpans: Span[];
  let exporter: SentryMastraExporter;

  beforeEach(() => {
    _INTERNAL_clearAiProviderSkips();
    getMainCarrier().__SENTRY__ = undefined;
    const client = new TestClient(
      getDefaultTestClientOptions({
        dsn: 'https://public@dsn.ingest.sentry.io/1337',
        tracesSampleRate: 1,
        traceLifecycle: 'stream',
      }),
    );
    setCurrentClient(client);
    client.init();

    endedSpans = [];
    client.on('spanEnd', span => endedSpans.push(span));
    exporter = new SentryMastraExporter();
  });

  afterEach(() => {
    _INTERNAL_clearAiProviderSkips();
    getMainCarrier().__SENTRY__ = undefined;
  });

  async function run(...events: MastraTracingEvent[]): Promise<void> {
    for (const event of events) {
      await exporter.exportTracingEvent(event);
    }
  }

  // Mastra reaches providers through the fetch-based `@ai-sdk/*` packages, never through the
  // `openai` / `@anthropic-ai/sdk` / `@google/genai` clients those integrations patch. There is no
  // duplicate span to suppress, so skipping would only drop the app's own direct SDK calls.
  it('never skips raw provider wrapping', async () => {
    expect(_INTERNAL_shouldSkipAiProviderWrapping(OPENAI_INTEGRATION_NAME)).toBe(false);

    await exporter.exportTracingEvent(started(makeSpan()));

    expect(_INTERNAL_shouldSkipAiProviderWrapping(OPENAI_INTEGRATION_NAME)).toBe(false);
  });

  it('names agent spans `invoke_agent {name}` and sets the gen_ai op', async () => {
    const span = makeSpan({ entityName: 'weather_agent' });
    await run(started(span), ended(span));

    const json = spanToStaticSpanJSON(endedSpans[0]!);
    expect(json.description).toBe('invoke_agent weather_agent');
    expect(json.data[SENTRY_OP]).toBe(GEN_AI_INVOKE_AGENT);
    expect(json.data[SENTRY_ORIGIN]).toBe('auto.ai.mastra');
    expect(json.data[GEN_AI_OPERATION_NAME]).toBe('invoke_agent');
    expect(json.data[GEN_AI_AGENT_NAME]).toBe('weather_agent');
    expect(json.data[GEN_AI_PIPELINE_NAME]).toBe('weather_agent');
  });

  it('names generation spans `chat {model}` and maps usage to the current conventions', async () => {
    const span = makeSpan({
      id: 'gen-1',
      type: 'model_generation',
      name: 'generation',
      attributes: {
        model: 'gpt-5',
        provider: 'openai',
        usage: {
          inputTokens: 10,
          outputTokens: 4,
          outputDetails: { reasoning: 3 },
          inputDetails: { cacheRead: 2, cacheWrite: 5 },
        },
      },
    });
    await run(started(span), ended(span));

    const json = spanToStaticSpanJSON(endedSpans[0]!);
    expect(json.description).toBe('chat gpt-5');
    expect(json.data[SENTRY_OP]).toBe(GEN_AI_CHAT);
    expect(json.data[GEN_AI_PROVIDER_NAME]).toBe('openai');
    expect(json.data[GEN_AI_USAGE_INPUT_TOKENS]).toBe(10);
    expect(json.data[GEN_AI_USAGE_OUTPUT_TOKENS]).toBe(4);
    expect(json.data[GEN_AI_USAGE_TOTAL_TOKENS]).toBe(14);
    expect(json.data[GEN_AI_USAGE_REASONING_OUTPUT_TOKENS]).toBe(3);
    expect(json.data[GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS]).toBe(2);
    expect(json.data[GEN_AI_USAGE_CACHE_CREATION_INPUT_TOKENS]).toBe(5);
    expect(json.data['gen_ai.usage.reasoning_tokens']).toBeUndefined();
    expect(json.data[GEN_AI_RESPONSE_TEXT]).toBeUndefined();
    expect(json.data[GEN_AI_RESPONSE_TOOL_CALLS]).toBeUndefined();
  });

  it('records the provider-reported cost on the generation span only', async () => {
    const agent = makeSpan({ id: 'agent-1', entityName: 'agent' });
    const gen = makeSpan({
      id: 'gen-1',
      type: 'model_generation',
      parentSpanId: 'agent-1',
      attributes: { model: 'gpt-5', costContext: REPORTED_COST },
    });
    await run(started(agent), started(gen), ended(gen), ended(agent));

    const spans = endedSpans.map(span => spanToStaticSpanJSON(span));
    expect(spans.find(span => span.description === 'chat gpt-5')!.data[GEN_AI_COST_TOTAL_TOKENS]).toBe(0.0123);
    expect(
      spans.find(span => span.description === 'invoke_agent agent')!.data[GEN_AI_COST_TOTAL_TOKENS],
    ).toBeUndefined();
  });

  it('records a reported cost of 0 from OpenRouter', async () => {
    const costContext = {
      ...REPORTED_COST,
      estimatedCost: 0,
      costMetadata: { source: 'provider_reported', sdkProvider: 'openrouter' },
    };
    const span = makeSpan({ id: 'gen-1', type: 'model_generation', attributes: { model: 'gpt-5', costContext } });
    await run(started(span), ended(span));

    expect(spanToStaticSpanJSON(endedSpans[0]!).data[GEN_AI_COST_TOTAL_TOKENS]).toBe(0);
  });

  it.each([
    ['a cost that is not provider-reported', { ...REPORTED_COST, costMetadata: { source: 'estimated' } }],
    ['a cost in another unit', { ...REPORTED_COST, costUnit: 'EUR' }],
    [
      'a cost of 0 from AI Gateway',
      {
        ...REPORTED_COST,
        estimatedCost: 0,
        costMetadata: { source: 'provider_reported', sdkProvider: 'vercel_ai_gateway' },
      },
    ],
  ])('records no cost for %s', async (_, costContext) => {
    const span = makeSpan({ id: 'gen-1', type: 'model_generation', attributes: { model: 'gpt-5', costContext } });
    await run(started(span), ended(span));

    expect(spanToStaticSpanJSON(endedSpans[0]!).data[GEN_AI_COST_TOTAL_TOKENS]).toBeUndefined();
  });

  it('maps classifier evaluations to `evaluate {model}` spans', async () => {
    const attributes = { classifierId: 'sentiment', modelId: 'jev-1', provider: 'typesafe.evaluation' };
    const span = makeSpan({ id: 'eval-1', type: 'classifier_evaluation', name: "classifier evaluate: 'sentiment'" });
    await run(
      started({ ...span, attributes }),
      ended({ ...span, attributes: { ...attributes, usage: { inputTokens: 30, outputTokens: 2 } } }),
    );

    const json = spanToStaticSpanJSON(endedSpans[0]!);
    expect(json.description).toBe('decide jev-1');
    expect(json.data).toMatchObject({
      [SENTRY_OP]: GEN_AI_DECIDE,
      [SENTRY_ORIGIN]: 'auto.ai.mastra',
      [GEN_AI_OPERATION_NAME]: 'decide',
      [GEN_AI_REQUEST_MODEL]: 'jev-1',
      [GEN_AI_PROVIDER_NAME]: 'typesafe.evaluation',
      [GEN_AI_USAGE_INPUT_TOKENS]: 30,
      [GEN_AI_USAGE_OUTPUT_TOKENS]: 2,
      [GEN_AI_USAGE_TOTAL_TOKENS]: 32,
    });
  });

  it.each([
    ['agent', { entityName: 'support_agent' }, 'support_agent'],
    ['agent', { entityId: 'agent-42' }, 'agent-42'],
    ['tool', { entityName: 'get_weather' }, undefined],
    [undefined, {}, undefined],
  ])(
    'records the agent name of a classifier evaluation with entityType `%s`',
    async (entityType, entity, agentName) => {
      const span = makeSpan({ id: 'eval-1', type: 'classifier_evaluation', entityType, ...entity });
      await run(started(span), ended(span));

      expect(spanToStaticSpanJSON(endedSpans[0]!).data[GEN_AI_AGENT_NAME]).toBe(agentName);
    },
  );

  it('records the nearest agent on a classifier evaluation inside a tool, across dropped spans', async () => {
    const outer = makeSpan({ id: 'outer', entityType: 'agent', entityName: 'router_agent' });
    const tool = makeSpan({ id: 'tool', parentSpanId: 'outer', type: 'tool_call', entityType: 'tool' });
    const inner = makeSpan({ id: 'inner', parentSpanId: 'tool', entityType: 'agent', entityName: 'support_agent' });
    const step = makeSpan({ id: 'step', parentSpanId: 'inner', type: 'processor_run', entityType: 'processor' });
    const evaluation = makeSpan({
      id: 'eval-1',
      parentSpanId: 'step',
      type: 'classifier_evaluation',
      entityType: 'processor',
      entityName: 'moderation',
    });

    await run(
      started(outer),
      started(tool),
      started(inner),
      started(step),
      started(evaluation),
      // The agent ends first, so the name has to come from the start of the evaluation.
      ended(step),
      ended(inner),
      ended(evaluation),
    );

    const evaluationSpan = endedSpans.find(span => spanToStaticSpanJSON(span).data[SENTRY_OP] === GEN_AI_DECIDE)!;
    expect(spanToStaticSpanJSON(evaluationSpan).data[GEN_AI_AGENT_NAME]).toBe('support_agent');
  });

  it('records no agent name on a classifier evaluation inside a workflow with no agent above it', async () => {
    const workflow = makeSpan({ id: 'wf', type: 'workflow_run', entityType: 'workflow_run', entityName: 'triage' });
    const evaluation = makeSpan({ id: 'eval-1', parentSpanId: 'wf', type: 'classifier_evaluation' });
    await run(started(workflow), started(evaluation), ended(evaluation));

    expect(spanToStaticSpanJSON(endedSpans[0]!).data[GEN_AI_AGENT_NAME]).toBeUndefined();
  });

  it('leaves a classifier evaluation span open for the call to end once it settles', async () => {
    const call: ClassifierEvaluationCall = {};
    const span = makeSpan({ id: 'eval-1', type: 'classifier_evaluation', attributes: { modelId: 'jev-1' } });

    setStartingClassifierEvaluation(call);
    await run(started(span), ended(span));

    expect(endedSpans).toHaveLength(0);
    expect(spanToStaticSpanJSON(call.span!).description).toBe('decide jev-1');

    call.end!();
    expect(endedSpans).toEqual([call.span]);
    expect(spanToStaticSpanJSON(call.span!).timestamp).toBe(span.endTime!.getTime() / 1000);
  });

  it('passes its own recording options to the classifier evaluation call', async () => {
    exporter = new SentryMastraExporter({ recordInputs: false, recordOutputs: false });
    const call: ClassifierEvaluationCall = {};

    setStartingClassifierEvaluation(call);
    await run(started(makeSpan({ id: 'eval-1', type: 'classifier_evaluation' })));

    expect(call).toMatchObject({ recordInputs: false, recordOutputs: false });
  });

  it('records the agent-level prompt and response as gen_ai messages', async () => {
    const span = makeSpan({
      entityName: 'agent',
      input: 'hi',
      output: { text: 'hello', files: [] },
      attributes: { instructions: 'be brief' },
    });
    await run(started(span), ended(span));

    const json = spanToStaticSpanJSON(endedSpans[0]!);
    expect(JSON.parse(String(json.data[GEN_AI_INPUT_MESSAGES]))).toEqual([
      { role: 'user', parts: [{ type: 'text', content: 'hi' }] },
    ]);
    expect(JSON.parse(String(json.data[GEN_AI_OUTPUT_MESSAGES]))).toEqual([
      { role: 'assistant', parts: [{ type: 'text', content: 'hello' }] },
    ]);
    expect(json.data[GEN_AI_RESPONSE_TEXT]).toBe('hello');
    expect(JSON.parse(String(json.data[GEN_AI_SYSTEM_INSTRUCTIONS]))).toEqual([{ type: 'text', content: 'be brief' }]);
  });

  it('keeps reasoning, tool calls and the final answer when a model reports a warning', async () => {
    const span = makeSpan({
      type: 'model_generation',
      attributes: { model: 'gpt-5' },
      output: {
        text: 'hello',
        reasoning: [
          { type: 'reasoning', runId: 'run-1', from: 'AGENT', payload: { id: 'r1', text: 'use the weather tool' } },
        ],
        reasoningText: 'use the weather tool',
        warnings: [{ type: 'unsupported-setting', setting: 'temperature' }],
        toolCalls: [{ toolCallId: 'call-1', toolName: 'weather', args: { city: 'Paris' } }],
      },
    });
    await run(started(span), ended(span));

    const json = spanToStaticSpanJSON(endedSpans[0]!);
    expect(JSON.parse(String(json.data[GEN_AI_OUTPUT_MESSAGES]))).toEqual([
      {
        role: 'assistant',
        parts: [
          { type: 'reasoning', content: 'use the weather tool' },
          { type: 'tool_call', name: 'weather', arguments: { city: 'Paris' } },
          { type: 'text', content: 'hello' },
        ],
      },
    ]);
  });

  it('records the answer when OpenAI streams a reasoning item without a summary', async () => {
    const span = makeSpan({
      type: 'model_generation',
      attributes: { model: 'gpt-5' },
      output: {
        reasoning: [{ type: 'reasoning', runId: 'run-1', from: 'AGENT', payload: { id: 'rs_1:0', text: '' } }],
        text: 'It is 22C.',
      },
    });
    await run(started(span), ended(span));

    const json = spanToStaticSpanJSON(endedSpans[0]!);
    expect(JSON.parse(String(json.data[GEN_AI_OUTPUT_MESSAGES]))).toEqual([
      { role: 'assistant', parts: [{ type: 'text', content: 'It is 22C.' }] },
    ]);
  });

  it('records media, tool results and unknown parts of the model input as gen_ai parts', async () => {
    const span = makeSpan({
      type: 'model_generation',
      attributes: { model: 'gpt-5', provider: 'openai' },
      input: {
        messages: [
          {
            role: 'user',
            content: [
              { type: 'image', image: new URL('https://example.com/map.png') },
              { type: 'file', data: new Uint8Array([1, 2]), mediaType: 'application/pdf' },
              { type: 'image', image: 'data:image/png;base64,AAAA' },
            ],
          },
          {
            role: 'assistant',
            content: [{ type: 'tool-call', toolCallId: 'call-1', toolName: 'weather', input: { city: 'Berlin' } }],
          },
          {
            role: 'tool',
            content: [
              { type: 'tool-result', toolCallId: 'call-1', toolName: 'weather', output: { type: 'json', value: 22 } },
              { type: 'tool-approval-response', approvalId: 'a-1', approved: true },
            ],
          },
        ],
      },
    });
    await run(started(span), ended(span));

    expect(JSON.parse(String(spanToStaticSpanJSON(endedSpans[0]!).data[GEN_AI_INPUT_MESSAGES]))).toEqual([
      {
        role: 'user',
        parts: [
          { type: 'uri', modality: 'image', uri: 'https://example.com/map.png' },
          { type: 'blob', mime_type: 'application/pdf' },
          { type: 'blob', modality: 'image', mime_type: 'image/png' },
        ],
      },
      { role: 'assistant', parts: [{ type: 'tool_call', name: 'weather', arguments: { city: 'Berlin' } }] },
      {
        role: 'tool',
        parts: [
          { type: 'tool_call_response', response: 22 },
          { type: 'openai.tool-approval-response', approvalId: 'a-1', approved: true },
        ],
      },
    ]);
  });

  it('records structured output, files and sources of a reply as gen_ai parts', async () => {
    const span = makeSpan({
      type: 'model_generation',
      attributes: { model: 'gpt-5', provider: 'openai' },
      output: {
        text: '',
        object: { temperature: 22 },
        files: [{ type: 'file', runId: 'run-1', payload: { data: 'AAAA', mimeType: 'image/png' } }],
        sources: [
          {
            type: 'source',
            runId: 'run-1',
            payload: { id: 's-1', sourceType: 'url', url: 'https://example.com', providerMetadata: {} },
          },
        ],
      },
    });
    await run(started(span), ended(span));

    expect(JSON.parse(String(spanToStaticSpanJSON(endedSpans[0]!).data[GEN_AI_OUTPUT_MESSAGES]))).toEqual([
      {
        role: 'assistant',
        parts: [
          { type: 'text', content: '{"temperature":22}' },
          { type: 'blob', modality: 'image', mime_type: 'image/png' },
          { type: 'openai.source', id: 's-1', sourceType: 'url', url: 'https://example.com' },
        ],
      },
    ]);
  });

  it('keeps the record of a workflow, which is not a chat message', async () => {
    const input = { city: 'Berlin' };
    const output = { text: 'forecast', temperature: 22 };
    const span = makeSpan({ type: 'workflow_run', entityName: 'weather_workflow', input, output });
    await run(started(span), ended(span));

    const json = spanToStaticSpanJSON(endedSpans[0]!);
    expect(JSON.parse(String(json.data[GEN_AI_INPUT_MESSAGES]))).toEqual(input);
    expect(JSON.parse(String(json.data[GEN_AI_OUTPUT_MESSAGES]))).toEqual(output);
  });

  it.each([
    ['a string output', 'hello', 'hello'],
    ['a `{ text }` output', { text: 'hello' }, 'hello'],
  ] as const)('sets gen_ai.response.text from %s on a generation span', async (_label, output, expected) => {
    const span = makeSpan({
      id: 'gen-text',
      type: 'model_generation',
      name: 'generation',
      output,
      attributes: { model: 'gpt-5' },
    });
    await run(started(span), ended(span));

    expect(spanToStaticSpanJSON(endedSpans[0]!).data[GEN_AI_RESPONSE_TEXT]).toBe(expected);
  });

  it.each([
    [
      'workflow_run',
      { type: 'workflow_run' as const, entityName: 'math_workflow' },
      'invoke_agent math_workflow',
      GEN_AI_INVOKE_AGENT,
    ],
    [
      'rag_embedding',
      { type: 'rag_embedding' as const, attributes: { model: 'text-embedding-3' } },
      'embeddings text-embedding-3',
      GEN_AI_EMBEDDINGS,
    ],
    [
      'mcp_tool_call',
      { type: 'mcp_tool_call' as const, entityName: 'search' },
      'execute_tool search',
      GEN_AI_EXECUTE_TOOL,
    ],
    ['entityId when entityName is missing', { entityId: 'agent-42' }, 'invoke_agent agent-42', GEN_AI_INVOKE_AGENT],
  ])('names a %s span', async (_label, overrides, description, op) => {
    const span = makeSpan(overrides);
    await run(started(span), ended(span));

    const json = spanToStaticSpanJSON(endedSpans[0]!);
    expect(json.description).toBe(description);
    expect(json.data[SENTRY_OP]).toBe(op);
  });

  it('omits inputs and outputs when recording is disabled', async () => {
    exporter = new SentryMastraExporter({ recordInputs: false, recordOutputs: false });
    const span = makeSpan({ entityName: 'agent', input: { secret: 'pii' }, output: { text: 'pii' } });
    await run(started(span), ended(span));

    const json = spanToStaticSpanJSON(endedSpans[0]!);
    expect(json.data[GEN_AI_INPUT_MESSAGES]).toBeUndefined();
    expect(json.data[GEN_AI_OUTPUT_MESSAGES]).toBeUndefined();
    expect(JSON.stringify(json.data)).not.toContain('pii');
  });

  it('re-parents a tool onto the generation across a dropped model_step', async () => {
    const agent = makeSpan({ id: 'agent-1', entityName: 'agent' });
    const gen = makeSpan({
      id: 'gen-1',
      type: 'model_generation',
      parentSpanId: 'agent-1',
      attributes: { model: 'gpt-5' },
    });
    const step = makeSpan({ id: 'step-1', type: 'model_step', parentSpanId: 'gen-1' });
    const tool = makeSpan({
      id: 'tool-1',
      type: 'tool_call',
      parentSpanId: 'step-1',
      entityName: 'get_weather',
      input: { city: 'Berlin' },
    });

    await run(
      started(agent),
      started(gen),
      started(step),
      started(tool),
      ended(tool),
      ended(step),
      ended(gen),
      ended(agent),
    );

    const json = endedSpans.map(span => spanToStaticSpanJSON(span));
    const toolJson = json.find(span => span.description === 'execute_tool get_weather');
    const chatJson = json.find(span => span.description === 'chat gpt-5');
    expect(toolJson).toBeDefined();
    expect(chatJson).toBeDefined();
    expect(toolJson!.data[SENTRY_OP]).toBe(GEN_AI_EXECUTE_TOOL);
    expect(toolJson!.data[GEN_AI_TOOL_NAME]).toBe('get_weather');
    expect(toolJson!.data[GEN_AI_TOOL_CALL_ARGUMENTS]).toBe('{"city":"Berlin"}');
    expect(toolJson!.parent_span_id).toBe(chatJson!.span_id);
  });

  it('rolls model usage up onto the parent agent', async () => {
    const agent = makeSpan({ id: 'agent-1', entityName: 'agent' });
    const gen = makeSpan({
      id: 'gen-1',
      type: 'model_generation',
      parentSpanId: 'agent-1',
      attributes: {
        model: 'gpt-5',
        responseModel: 'gpt-5-2026',
        usage: { inputTokens: 10, outputTokens: 4 },
      },
    });

    await run(started(agent), started(gen), ended(gen), ended(agent));

    const agentJson = endedSpans
      .map(span => spanToStaticSpanJSON(span))
      .find(span => span.description === 'invoke_agent agent');
    expect(agentJson).toBeDefined();
    expect(agentJson!.data[GEN_AI_USAGE_INPUT_TOKENS]).toBe(10);
    expect(agentJson!.data[GEN_AI_USAGE_OUTPUT_TOKENS]).toBe(4);
    expect(agentJson!.data[GEN_AI_USAGE_TOTAL_TOKENS]).toBe(14);
    expect(agentJson!.data[GEN_AI_RESPONSE_MODEL]).toBe('gpt-5-2026');
  });

  it('sums usage across multiple generations onto the parent agent', async () => {
    const agent = makeSpan({ id: 'agent-1', entityName: 'agent' });
    const first = makeSpan({
      id: 'gen-1',
      type: 'model_generation',
      parentSpanId: 'agent-1',
      attributes: {
        model: 'gpt-5',
        usage: { inputTokens: 10, outputTokens: 4, inputDetails: { cacheRead: 2 } },
      },
    });
    const second = makeSpan({
      id: 'gen-2',
      type: 'model_generation',
      parentSpanId: 'agent-1',
      attributes: {
        model: 'gpt-5',
        responseModel: 'gpt-5-2026',
        usage: { inputTokens: 30, outputTokens: 8, inputDetails: { cacheRead: 1 } },
      },
    });

    await run(started(agent), started(first), ended(first), started(second), ended(second), ended(agent));

    const agentJson = endedSpans
      .map(span => spanToStaticSpanJSON(span))
      .find(span => span.description === 'invoke_agent agent');
    expect(agentJson).toBeDefined();
    expect(agentJson!.data[GEN_AI_USAGE_INPUT_TOKENS]).toBe(40);
    expect(agentJson!.data[GEN_AI_USAGE_OUTPUT_TOKENS]).toBe(12);
    expect(agentJson!.data[GEN_AI_USAGE_TOTAL_TOKENS]).toBe(52);
    expect(agentJson!.data[GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS]).toBe(3);
    expect(agentJson!.data[GEN_AI_RESPONSE_MODEL]).toBe('gpt-5-2026');
  });

  it('marks the span errored without capturing a reconstructed exception', async () => {
    const span = makeSpan({ errorInfo: { message: 'boom', name: 'ToolError' } });
    await run(started(span), ended(span));

    const json = spanToStaticSpanJSON(endedSpans[0]!);
    expect(json.status).toBe('internal_error');
    expect(json.data[ERROR_TYPE]).toBe('ToolError');
  });

  it.each([
    ['model_chunk'],
    ['model_step'],
    ['model_inference'],
    ['workflow_step'],
    ['memory_operation'],
    ['processor_run'],
    ['scorer_run'],
    ['generic'],
    ['some_future_span_type'],
  ])('drops %s spans, which have no conventional gen_ai op', async spanType => {
    const span = makeSpan({ id: 'x-1', type: spanType, name: spanType });
    await run(started(span), ended(span));

    expect(endedSpans).toHaveLength(0);
  });

  it('drops event spans, which have no duration', async () => {
    const span = makeSpan({ isEvent: true, entityName: 'agent' });
    await run(started(span), ended(span));

    expect(endedSpans).toHaveLength(0);
  });

  it('emits only conventional attributes', async () => {
    const span = makeSpan({
      entityName: 'agent',
      metadata: { threadId: 'thread-9' },
    });
    await run(started(span), ended(span));

    const json = spanToStaticSpanJSON(endedSpans[0]!);
    expect(Object.keys(json.data).filter(key => key.startsWith('mastra.'))).toEqual([]);
    expect(json.data[GEN_AI_CONVERSATION_ID]).toBe('thread-9');
  });

  it.each([
    [
      'conversationId over threadId',
      { attributes: { conversationId: 'conv-1' }, metadata: { threadId: 'thread-9', runId: 'run-3' } },
      'conv-1',
    ],
    ['threadId, ignoring runId', { metadata: { threadId: 'thread-9', runId: 'run-3' } }, 'thread-9'],
  ] as const)('sets gen_ai.conversation.id from %s', async (_label, overrides, expected) => {
    const span = makeSpan({ entityName: 'agent', ...overrides });
    await run(started(span), ended(span));

    expect(spanToStaticSpanJSON(endedSpans[0]!).data[GEN_AI_CONVERSATION_ID]).toBe(expected);
  });

  it('keeps the conversation id from Sentry.setConversationId when the span updates and ends', async () => {
    getClient()!.addIntegration(conversationIdIntegration());
    setConversationId('chat-1');
    const span = makeSpan({ entityName: 'agent', metadata: { threadId: 'thread-9' } });
    await run(started(span), { type: 'span_updated', exportedSpan: span }, ended(span));

    expect(spanToStaticSpanJSON(endedSpans[0]!).data[GEN_AI_CONVERSATION_ID]).toBe('chat-1');
  });

  it('does not use runId as gen_ai.conversation.id', async () => {
    const span = makeSpan({ entityName: 'agent', metadata: { runId: 'run-3' } });
    await run(started(span), ended(span));

    expect(spanToStaticSpanJSON(endedSpans[0]!).data[GEN_AI_CONVERSATION_ID]).toBeUndefined();
  });

  it('falls back to the bare operation name when there is no identifier', async () => {
    const span = makeSpan({ id: 'gen-2', type: 'model_generation', name: 'mastra name', attributes: {} });
    await run(started(span), ended(span));

    expect(spanToStaticSpanJSON(endedSpans[0]!).description).toBe('chat');
  });

  it('stays inert when no Sentry client is present', async () => {
    getMainCarrier().__SENTRY__ = undefined;
    const span = makeSpan();
    await expect(exporter.exportTracingEvent(started(span))).resolves.toBeUndefined();
  });

  it('does not hang on a cyclic parent chain of dropped spans', async () => {
    const a = makeSpan({ id: 'A', type: 'model_chunk', parentSpanId: 'B' });
    const b = makeSpan({ id: 'B', type: 'model_chunk', parentSpanId: 'A' });
    await run(started(a), started(b));

    const child = makeSpan({ id: 'child', entityName: 'agent', parentSpanId: 'A' });
    await run(started(child), ended(child));

    expect(endedSpans).toHaveLength(1);
    expect(spanToStaticSpanJSON(endedSpans[0]!).description).toBe('invoke_agent agent');
  });

  it('does not grow without bound when spans never end', async () => {
    for (let i = 0; i < 1_500; i++) {
      await run(started(makeSpan({ id: `never-ends-${i}`, entityName: 'agent' })));
    }

    const fresh = makeSpan({ id: 'fresh', entityName: 'agent' });
    await run(started(fresh), ended(fresh));
    expect(endedSpans.some(span => spanToStaticSpanJSON(span).description === 'invoke_agent agent')).toBe(true);
  });

  it('ends the oldest Sentry span when the tracking map evicts it', async () => {
    await run(started(makeSpan({ id: 'oldest', entityName: 'oldest' })));

    for (let i = 0; i < 1_000; i++) {
      await run(started(makeSpan({ id: `later-${i}`, entityName: 'agent' })));
    }

    expect(endedSpans.map(span => spanToStaticSpanJSON(span).description)).toEqual(['invoke_agent oldest']);
  });

  it('emits gen_ai.request.stop_sequences as a list, not a JSON string', async () => {
    const span = makeSpan({
      id: 'gen-stop',
      type: 'model_generation',
      attributes: { model: 'gpt-5', parameters: { stopSequences: ['\n\n', 'END'] } },
    });
    await run(started(span), ended(span));

    expect(spanToStaticSpanJSON(endedSpans[0]!).data[GEN_AI_REQUEST_STOP_SEQUENCES]).toEqual(['\n\n', 'END']);
  });

  // Parentless dropped spans used to be stored under a falsy sentinel that `LRUMap.remove` never
  // deleted, so they filled the map and evicted live mappings, breaking re-parenting.
  it('does not let ended parentless dropped spans evict a live re-parenting entry', async () => {
    const agent = makeSpan({ id: 'agent-1', entityName: 'agent' });
    const openStep = makeSpan({ id: 'step-1', type: 'model_step', parentSpanId: 'agent-1' });
    await run(started(agent), started(openStep));

    for (let i = 0; i < 1_500; i++) {
      const orphan = makeSpan({ id: `orphan-${i}`, type: 'model_chunk' });
      await run(started(orphan), ended(orphan));
    }

    const tool = makeSpan({ id: 'tool-1', type: 'tool_call', parentSpanId: 'step-1', entityName: 'get_weather' });
    await run(started(tool), ended(tool), ended(agent));

    const json = endedSpans.map(span => spanToStaticSpanJSON(span));
    const toolJson = json.find(span => span.description === 'execute_tool get_weather');
    const agentJson = json.find(span => span.description === 'invoke_agent agent');
    expect(toolJson).toBeDefined();
    expect(agentJson).toBeDefined();
    expect(toolJson!.parent_span_id).toBe(agentJson!.span_id);
  });

  it('ends the previous Sentry span when a span id starts twice', async () => {
    await run(started(makeSpan({ id: 'dup', entityName: 'first' })));
    const second = makeSpan({ id: 'dup', entityName: 'second' });
    await run(started(second), ended(second));

    expect(endedSpans.map(span => spanToStaticSpanJSON(span).description)).toEqual([
      'invoke_agent first',
      'invoke_agent second',
    ]);
  });

  it('drops span types that only exist on Object.prototype', async () => {
    const span = makeSpan({ id: 'proto-1', type: 'toString' as MastraSpanType, entityName: 'agent' });
    await run(started(span), ended(span));

    expect(endedSpans).toHaveLength(0);
  });
});
