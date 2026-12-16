import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GEN_AI_AGENT_NAME,
  GEN_AI_COST_TOTAL_TOKENS,
  GEN_AI_FUNCTION_ID,
  GEN_AI_INPUT_MESSAGES,
  GEN_AI_OUTPUT_MESSAGES,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_RESPONSE_FINISH_REASONS,
  GEN_AI_RESPONSE_STREAMING,
  GEN_AI_SYSTEM_INSTRUCTIONS,
  GEN_AI_TOOL_CALL_ARGUMENTS,
  GEN_AI_TOOL_CALL_RESULT,
  GEN_AI_TOOL_DEFINITIONS,
  GEN_AI_USAGE_INPUT_TOKENS,
  GEN_AI_USAGE_OUTPUT_TOKENS,
} from '@sentry/conventions/attributes';
import type { Integration, Span } from '@sentry/core';
import * as SentryCore from '@sentry/core';
import { getActiveSpan, getMainCarrier, setCurrentClient, spanToStaticSpanJSON, startSpan } from '@sentry/core';
import {
  endPendingEveSpans,
  eveSpanEvents,
  registerEveSpans,
  isEveAiSdkCall,
  runInEveModelCallSpan,
  runInEveToolSpan,
  setupEveSpans,
} from '../../src/ai/eve';
import { getEveSpan, runKey } from '../../src/ai/eve/spans';
import { eveIntegration } from '../../src/eve';
import { vercelAIIntegration } from '../../src/integrations/vercel-ai';
import { createSpanFromMessage } from '../../src/integrations/vercel-ai/vercel-ai-dc-subscriber';
import { getDefaultTestClientOptions, TestClient } from '../mocks/client';

const AGENT = 'weather-agent';
const EVE_CALL = { functionId: AGENT, recordInputs: false, recordOutputs: false };

let sessionCounter = 0;

function eveState(): { get: () => unknown; set: (value: unknown) => void } {
  let value: unknown;
  return {
    get: () => value,
    set: next => {
      value = next;
    },
  };
}

describe('eve spans from instrumentation events', () => {
  let startedSpans: Span[];
  let endedSpans: Span[];
  let sessionId: string;

  function setupClient(
    options: {
      dataCollection?: { genAI?: { inputs?: boolean; outputs?: boolean } };
      integrations?: Integration[];
    } = {},
    withEve = true,
  ): void {
    getMainCarrier().__SENTRY__ = undefined;
    const client = new TestClient(
      getDefaultTestClientOptions({
        dsn: 'https://public@dsn.ingest.sentry.io/1337',
        tracesSampleRate: 1,
        ...options,
        integrations: [...(options.integrations ?? []), ...(withEve ? [eveIntegration()] : [])],
      }),
    );
    setCurrentClient(client);
    client.init();
    if (withEve) {
      registerEveSpans(client);
    }
    startedSpans = [];
    endedSpans = [];
    client.on('spanStart', span => startedSpans.push(span));
    client.on('spanEnd', span => endedSpans.push(span));
  }

  beforeEach(() => {
    setupEveSpans({ frameworkVersion: '1.16.0' });
    setupClient();
    sessionId = `wrun_${++sessionCounter}`;
    eveSpanEvents['delivery.consumed']({ sessionId, agentName: AGENT });
  });

  afterEach(() => {
    getMainCarrier().__SENTRY__ = undefined;
    vi.restoreAllMocks();
  });

  const scope = (runId = 'run_0'): { sessionId: string; runId: string; attempt: number; functionId: string } => ({
    sessionId,
    runId,
    attempt: 0,
    functionId: AGENT,
  });

  const json = (span: Span): ReturnType<typeof spanToStaticSpanJSON> => spanToStaticSpanJSON(span);
  const ended = (op: string): ReturnType<typeof spanToStaticSpanJSON>[] =>
    endedSpans.map(json).filter(span => span.op === op);

  function startRun(runId = 'run_0'): void {
    eveSpanEvents['model.started']({
      scope: scope(runId),
      operation: { modelId: 'openai/gpt-4o-mini', operationId: 'ai.streamText', provider: 'openrouter' },
      runtimeContext: { tenant: 'acme' },
    });
  }

  function settleRun(runId = 'run_0', outcome = 'completed'): void {
    eveSpanEvents['model.settled']({ scope: scope(runId), outcome });
  }

  function modelCall(runId: string, content: unknown[], finishReason: string, providerMetadata?: unknown): void {
    const key = `model:${sessionId}:${runId}:0:0:0`;
    eveSpanEvents['model.call.started']({
      idempotencyKey: key,
      scope: scope(runId),
      model: { modelId: 'openai/gpt-4o-mini', provider: 'openrouter' },
      input: {
        instructions: [{ role: 'system', content: 'Use get_weather.' }],
        messages: [{ role: 'user', content: 'What is the weather in Paris?' }],
        tools: [{ name: 'get_weather' }],
      },
    });
    eveSpanEvents['model.call.settled']({
      idempotencyKey: key,
      scope: scope(runId),
      outcome: 'completed',
      content: content as never,
      usage: { inputTokens: 100, outputTokens: 10 },
      providerMetadata,
      finishReason,
      responseId: `resp_${runId}`,
    });
  }

  function requestTool(callId: string, toolName = 'get_weather'): ReturnType<typeof eveState> {
    const state = eveState();
    eveSpanEvents['call.requested']({ scope: scope(), callId, toolName, input: { city: 'Paris' } }, { state });
    return state;
  }

  function settleTool(
    state: ReturnType<typeof eveState>,
    outcome: string,
    settled: { output?: unknown; error?: { name?: string; code?: string; message?: string } } = {},
  ): void {
    eveSpanEvents['call.settled']({ outcome, ...settled }, { state });
  }

  function runTool<T>(callId: string, execute: () => Promise<T>, toolName = 'get_weather'): PromiseLike<T> | undefined {
    return runInEveToolSpan({ ...EVE_CALL, toolCallId: callId, toolCall: { toolName } }, execute);
  }

  async function weatherRun(): Promise<void> {
    startRun();
    modelCall(
      'run_0',
      [{ type: 'tool-call', callId: 'call_1', toolName: 'get_weather', input: { city: 'Paris' } }],
      'tool-calls',
      { gateway: { cost: '0.0012' } },
    );
    const state = requestTool('call_1');
    await runTool('call_1', async () => ({ condition: 'Sunny' }));
    settleTool(state, 'completed', { output: { condition: 'Sunny' } });
    settleRun();
  }

  it("nests a run's model call and tool call under its invoke_agent span", async () => {
    await weatherRun();

    const [run] = ended('gen_ai.invoke_agent');
    expect(run?.description).toBe(`invoke_agent ${AGENT}`);
    expect(run?.origin).toBe('auto.ai.eve');
    expect(
      endedSpans
        .map(json)
        .filter(span => span.parent_span_id === run?.span_id)
        .map(span => span.description),
    ).toEqual(['generate_content openai/gpt-4o-mini', 'execute_tool get_weather']);
  });

  it('records the agent, model, usage, cost, input and output on the run', async () => {
    await weatherRun();

    const [run] = ended('gen_ai.invoke_agent');
    expect(run?.data[GEN_AI_AGENT_NAME]).toBe(AGENT);
    expect(run?.data[GEN_AI_REQUEST_MODEL]).toBe('openai/gpt-4o-mini');
    expect(run?.data[GEN_AI_USAGE_INPUT_TOKENS]).toBe(100);
    expect(run?.data[GEN_AI_USAGE_OUTPUT_TOKENS]).toBe(10);
    expect(run?.data[GEN_AI_COST_TOTAL_TOKENS]).toBe(0.0012);
    expect(run?.data[GEN_AI_INPUT_MESSAGES]).toBe('[{"role":"user","content":"What is the weather in Paris?"}]');
    expect(run?.data[GEN_AI_OUTPUT_MESSAGES]).toBe(
      '[{"role":"assistant","parts":[{"type":"tool_call","id":"call_1","name":"get_weather","arguments":"{\\"city\\":\\"Paris\\"}"}],"finish_reason":"tool_call"}]',
    );
  });

  it('records the function id, runtime context and streaming on the run, like the Vercel AI spans', async () => {
    await weatherRun();

    const [run] = ended('gen_ai.invoke_agent');
    expect(run?.data[GEN_AI_FUNCTION_ID]).toBe(AGENT);
    expect(run?.data['vercel.ai.settings.context.tenant']).toBe('acme');
    expect(run?.data[GEN_AI_RESPONSE_STREAMING]).toBe(true);
  });

  it("records the input of a run's first model call on the run", () => {
    startRun();
    for (const [key, content] of [
      ['model:first', 'first question'],
      ['model:second', 'second question'],
    ] as const) {
      eveSpanEvents['model.call.started']({
        idempotencyKey: key,
        scope: scope(),
        model: { modelId: 'openai/gpt-4o-mini', provider: 'openrouter' },
        input: { messages: [{ role: 'user', content }] },
      });
      eveSpanEvents['model.call.settled']({ idempotencyKey: key, scope: scope(), outcome: 'completed' });
    }
    settleRun();

    expect(ended('gen_ai.invoke_agent')[0]?.data[GEN_AI_INPUT_MESSAGES]).toBe(
      '[{"role":"user","content":"first question"}]',
    );
  });

  it("records a model call's input, tools, finish reason and cost", async () => {
    await weatherRun();

    const [call] = ended('gen_ai.generate_content');
    expect(call?.data[GEN_AI_SYSTEM_INSTRUCTIONS]).toBe('[{"type":"text","content":"Use get_weather."}]');
    expect(call?.data[GEN_AI_TOOL_DEFINITIONS]).toBe('[{"name":"get_weather"}]');
    expect(call?.data[GEN_AI_RESPONSE_FINISH_REASONS]).toBe('["tool-calls"]');
    expect(call?.data[GEN_AI_COST_TOTAL_TOKENS]).toBe(0.0012);
  });

  it("records a tool call's arguments and result", async () => {
    await weatherRun();

    const [tool] = ended('gen_ai.execute_tool');
    expect(tool?.data[GEN_AI_TOOL_CALL_ARGUMENTS]).toBe('{"city":"Paris"}');
    expect(tool?.data[GEN_AI_TOOL_CALL_RESULT]).toBe('{"condition":"Sunny"}');
  });

  const CONTENT_ATTRIBUTES = [
    GEN_AI_INPUT_MESSAGES,
    GEN_AI_OUTPUT_MESSAGES,
    GEN_AI_SYSTEM_INSTRUCTIONS,
    GEN_AI_TOOL_DEFINITIONS,
    GEN_AI_TOOL_CALL_ARGUMENTS,
    GEN_AI_TOOL_CALL_RESULT,
  ];
  const recordedContent = (): string[][] =>
    endedSpans.map(span => CONTENT_ATTRIBUTES.filter(attribute => json(span).data[attribute] !== undefined));

  it('records no content when dataCollection.genAI turns it off', async () => {
    setupClient({ dataCollection: { genAI: { inputs: false, outputs: false } } });

    await weatherRun();

    expect(recordedContent()).toEqual([[], [], []]);
  });

  it("follows vercelAIIntegration's recordInputs and recordOutputs", async () => {
    setupClient({ integrations: [vercelAIIntegration({ recordInputs: false, recordOutputs: false })] });

    await weatherRun();

    expect(recordedContent()).toEqual([[], [], []]);
  });

  it('passes recordInputs the Vercel AI call info of each span type, and decides each span with it', async () => {
    const recordInputs = vi.fn((call: { type: string }) => call.type !== 'streamText');
    setupClient({ integrations: [vercelAIIntegration({ recordInputs })] });

    await weatherRun();

    expect(recordInputs).toHaveBeenCalledWith({
      type: 'streamText',
      event: {
        functionId: AGENT,
        modelId: 'openai/gpt-4o-mini',
        provider: 'openrouter',
        operationId: 'ai.streamText',
        runtimeContext: { tenant: 'acme' },
      },
    });
    expect(recordInputs).toHaveBeenCalledWith({
      type: 'languageModelCall',
      event: expect.objectContaining({ functionId: AGENT, modelId: 'openai/gpt-4o-mini', provider: 'openrouter' }),
    });
    expect(ended('gen_ai.invoke_agent')[0]?.data[GEN_AI_INPUT_MESSAGES]).toBeUndefined();
    expect(ended('gen_ai.generate_content')[0]?.data[GEN_AI_INPUT_MESSAGES]).toBe(
      '[{"role":"user","content":"What is the weather in Paris?"}]',
    );
  });

  it("runs vercelAIIntegration's span hooks on eve spans", async () => {
    const onSpanStart = vi.fn();
    const onSpanEnd = vi.fn();
    setupClient({ integrations: [vercelAIIntegration({ onSpanStart, onSpanEnd })] });

    await weatherRun();

    const call = (type: string): unknown => expect.objectContaining({ type });
    expect(onSpanStart).toHaveBeenCalledTimes(3);
    expect(onSpanStart).toHaveBeenNthCalledWith(1, expect.anything(), call('streamText'));
    expect(onSpanStart).toHaveBeenNthCalledWith(2, expect.anything(), call('languageModelCall'));
    expect(onSpanStart).toHaveBeenNthCalledWith(3, expect.anything(), call('executeTool'));
    expect(onSpanEnd).toHaveBeenCalledTimes(3);
    expect(onSpanEnd).toHaveBeenNthCalledWith(1, expect.anything(), call('languageModelCall'), {});
    expect(onSpanEnd).toHaveBeenNthCalledWith(2, expect.anything(), call('executeTool'), {});
    expect(onSpanEnd).toHaveBeenNthCalledWith(3, expect.anything(), call('streamText'), {});
  });

  it('marks a failed run and a failed model call', () => {
    startRun();
    eveSpanEvents['model.call.started']({
      idempotencyKey: 'model:failed',
      scope: scope(),
      model: { modelId: 'openai/gpt-4o-mini', provider: 'openrouter' },
    });
    eveSpanEvents['model.call.settled']({ idempotencyKey: 'model:failed', scope: scope(), outcome: 'failed' });
    settleRun('run_0', 'failed');

    expect(endedSpans.map(span => [json(span).op, json(span).status])).toEqual([
      ['gen_ai.generate_content', 'internal_error'],
      ['gen_ai.invoke_agent', 'internal_error'],
    ]);
  });

  it('ends a retried attempt as failed', () => {
    startRun();
    eveSpanEvents['model.retried']({ scope: scope() });

    expect(ended('gen_ai.invoke_agent').map(span => span.status)).toEqual(['internal_error']);
  });

  it.each([
    ['interrupted', 'internal_error'],
    ['abandoned', 'internal_error'],
    ['cancelled', 'cancelled'],
  ])('ends a %s run with status %s', (outcome, status) => {
    startRun();
    settleRun('run_0', outcome);

    expect(ended('gen_ai.invoke_agent').map(span => span.status)).toEqual([status]);
  });

  it('ends one span when eve repeats a start event', () => {
    startRun();
    startRun();
    settleRun();

    expect(startedSpans.map(json).filter(span => span.op === 'gen_ai.invoke_agent')).toHaveLength(1);
    expect(ended('gen_ai.invoke_agent')).toHaveLength(1);
  });

  describe('which ai calls the Vercel AI integration skips', () => {
    it("skips eve's own calls", () => {
      expect(createSpanFromMessage({ type: 'streamText', event: { ...EVE_CALL, modelId: 'gpt' } }, {})).toBeUndefined();
    });

    it("knows the agent name from setup's context, before any event", () => {
      setupEveSpans({ agentName: 'replayed-agent', frameworkVersion: '1.16.0' });

      expect(isEveAiSdkCall('streamText', { ...EVE_CALL, functionId: 'replayed-agent' })).toBe(true);
    });

    it("looks up no span for a call that is not eve's", async () => {
      const getActiveSpan = vi.spyOn(SentryCore, 'getActiveSpan');

      isEveAiSdkCall('generateText', { functionId: 'my-summary' });
      await runInEveModelCallSpan({ functionId: 'my-summary' }, async () => 'ran');

      expect(getActiveSpan).not.toHaveBeenCalled();
    });

    it('knows the agent name from delivery.consumed before any run', () => {
      eveSpanEvents['delivery.consumed']({ sessionId, agentName: 'dev-agent' });

      expect(isEveAiSdkCall('streamText', { ...EVE_CALL, functionId: 'dev-agent' })).toBe(true);
    });

    it.each([
      ['another functionId', { ...EVE_CALL, functionId: 'my-summary' }],
      ['no functionId', { recordInputs: false, recordOutputs: false }],
      ['no recording flags', { functionId: AGENT }],
    ])('keeps a user call with %s', (_, event) => {
      expect(createSpanFromMessage({ type: 'generateText', event }, {})).toBeDefined();
    });

    it("skips a subagent's own calls inside an eve tool", async () => {
      eveSpanEvents['session.started']({ sessionId: 'subagent-session', agentName: 'researcher' });
      requestTool('call_subagent', 'researcher');

      const skipped = await runTool(
        'call_subagent',
        async () => isEveAiSdkCall('streamText', { ...EVE_CALL, functionId: 'researcher' }),
        'researcher',
      );

      expect(skipped).toBe(true);
    });
  });

  describe("eve's decide()", () => {
    function startDecision(key: string, modelId = 'typesafe-ai/jev'): void {
      eveSpanEvents['decision.started']({
        idempotencyKey: key,
        model: { modelId },
        input: { state: 'refund please', questions: { wantsRefund: { type: 'boolean' } } },
      });
    }

    function settleDecision(key: string): void {
      eveSpanEvents['decision.settled']({
        idempotencyKey: key,
        outcome: 'completed',
        output: { answers: { wantsRefund: { type: 'boolean', probability: 0.99 } } },
        usage: { inputTokens: 275, outputTokens: 20, costUsd: 0.0001 },
      });
    }

    it('skips the one ai decide call for the same model', () => {
      startSpan({ name: 'POST /flow' }, () => {
        startDecision('decision:1');

        expect([
          isEveAiSdkCall('experimental_decide', { modelId: 'other-model' }),
          isEveAiSdkCall('experimental_decide', { modelId: 'typesafe-ai/jev' }),
          isEveAiSdkCall('experimental_decide', { modelId: 'typesafe-ai/jev' }),
        ]).toEqual([false, true, false]);
      });
    });

    it('forgets a decision that settled without an ai call', () => {
      startSpan({ name: 'POST /flow' }, () => {
        startDecision('decision:failed');
        settleDecision('decision:failed');

        expect(isEveAiSdkCall('experimental_decide', { modelId: 'typesafe-ai/jev' })).toBe(false);
      });
    });

    it('does not mark a refused decision as failed', () => {
      startDecision('decision:refused');
      eveSpanEvents['decision.settled']({
        idempotencyKey: 'decision:refused',
        outcome: 'refused',
        output: { refused: ['wantsRefund'] },
      });

      expect(ended('gen_ai.decide').map(span => span.status)).toEqual(['ok']);
    });

    it('skips the ai decide call without an active span', () => {
      startDecision('decision:no-span');

      expect(isEveAiSdkCall('experimental_decide', { modelId: 'typesafe-ai/jev' })).toBe(true);
    });

    it('forgets a decision that settles under another span than it started under', () => {
      startSpan({ name: 'POST /one' }, () => startDecision('decision:moved'));
      startSpan({ name: 'POST /two' }, () => settleDecision('decision:moved'));

      expect(isEveAiSdkCall('experimental_decide', { modelId: 'typesafe-ai/jev' })).toBe(false);
    });

    it('records file data in the state as a blob substitute', () => {
      eveSpanEvents['decision.started']({
        idempotencyKey: 'decision:file',
        model: { modelId: 'typesafe-ai/jev' },
        input: { state: [{ type: 'file', mediaType: 'image/png', data: 'aGVsbG8=' }], questions: {} },
      });
      settleDecision('decision:file');

      expect(ended('gen_ai.decide')[0]?.data[GEN_AI_INPUT_MESSAGES]).toBe(
        '[{"type":"evaluation","state":[{"type":"file","mediaType":"image/png","data":"[Blob substitute]"}],"questions":{}}]',
      );
    });

    it('nests under the eve tool that calls it, with content and cost', async () => {
      requestTool('call_decide', 'triage_ticket');

      const toolSpanId = await runTool(
        'call_decide',
        async () => {
          startDecision('decision:tool');
          settleDecision('decision:tool');
          return json(getActiveSpan() as Span).span_id;
        },
        'triage_ticket',
      );

      const [decide] = ended('gen_ai.decide');
      expect(decide?.parent_span_id).toBe(toolSpanId);
      expect(decide?.data[GEN_AI_INPUT_MESSAGES]).toBe(
        '[{"type":"evaluation","state":"refund please","questions":{"wantsRefund":{"type":"noul"}}}]',
      );
      expect(decide?.data[GEN_AI_OUTPUT_MESSAGES]).toBe(
        '[{"type":"evaluation","answers":{"wantsRefund":{"type":"noul","noul":0.99}}}]',
      );
      expect(decide?.data[GEN_AI_COST_TOTAL_TOKENS]).toBe(0.0001);
    });
  });

  describe('tool errors', () => {
    it('captures a tool that throws once, with its mechanism, and rethrows', async () => {
      const captureException = vi.spyOn(SentryCore, 'captureException');
      const error = new Error('Intentional eve tool failure');
      const state = requestTool('call_fail', 'fail_now');

      await expect(runTool('call_fail', () => Promise.reject(error), 'fail_now')).rejects.toBe(error);
      settleTool(state, 'failed', { error: { name: 'Error', code: 'tool_error', message: error.message } });

      expect(ended('gen_ai.execute_tool').map(span => span.status)).toEqual(['internal_error']);
      expect(captureException).toHaveBeenCalledTimes(1);
      expect(captureException).toHaveBeenCalledWith(error, {
        mechanism: { type: 'auto.ai.eve', handled: false },
        captureContext: undefined,
      });
    });

    it('captures a tool that failed outside the ai executeTool hook when it settles', () => {
      const captureException = vi.spyOn(SentryCore, 'captureException');
      const state = requestTool('call_workflow', 'run_workflow');

      settleTool(state, 'failed', {
        error: { name: 'TypeError', code: 'tool_error', message: 'Workflow tool failure' },
      });

      expect(ended('gen_ai.execute_tool').map(span => [span.description, span.status])).toEqual([
        ['execute_tool run_workflow', 'internal_error'],
      ]);
      const hint = {
        mechanism: { type: 'auto.ai.eve', handled: false },
        captureContext: { contexts: { eve: { error_code: 'tool_error' } } },
      };
      expect(captureException).toHaveBeenCalledWith(expect.any(Error), hint);
      expect(captureException).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'TypeError', message: 'Workflow tool failure' }),
        hint,
      );
    });

    it.each([
      ['interrupted', { error: new Error('The turn failed') }],
      ['abandoned', {}],
    ])('marks a tool call that settled %s as failed', async (outcome, settled) => {
      const state = requestTool(`call_${outcome}`);
      await runTool(`call_${outcome}`, async () => 'done');
      settleTool(state, outcome, settled);

      expect(ended('gen_ai.execute_tool').map(span => span.status)).toEqual(['internal_error']);
    });

    it('does not capture a tool that settled failed without an error', async () => {
      const captureException = vi.spyOn(SentryCore, 'captureException');
      const state = requestTool('call_no_error');
      await runTool('call_no_error', async () => 'done');
      settleTool(state, 'failed');

      expect(ended('gen_ai.execute_tool').map(span => span.status)).toEqual(['internal_error']);
      expect(captureException).not.toHaveBeenCalled();
    });

    it('marks a tool cancelled with its turn as cancelled, without capturing it', async () => {
      const captureException = vi.spyOn(SentryCore, 'captureException');
      const cancellation = Object.assign(new Error('The turn was cancelled.'), { name: 'TurnCancelledError' });
      const state = requestTool('call_cancelled');

      await expect(
        runTool('call_cancelled', () => Promise.reject(Object.assign(new Error('aborted'), { cause: cancellation }))),
      ).rejects.toThrow('aborted');
      eveSpanEvents['call.settled']({ outcome: 'interrupted', reason: 'turn-cancelled' }, { state });

      expect(ended('gen_ai.execute_tool').map(span => span.status)).toEqual(['cancelled']);
      expect(captureException).not.toHaveBeenCalled();
    });

    it('times a tool that ran outside the hook from its request to when eve settled it', () => {
      const state = eveState();
      eveSpanEvents['call.requested'](
        { scope: scope(), callId: 'call_session', toolName: 'run_workflow', startedAtMs: 1_700_000_001_000 },
        { state },
      );
      eveSpanEvents['call.settled']({ outcome: 'completed', acceptedAtMs: 1_700_000_004_000 }, { state });

      const [tool] = ended('gen_ai.execute_tool');
      expect([tool?.start_timestamp, tool?.timestamp]).toEqual([1_700_000_001, 1_700_000_004]);
    });

    it("times a tool a channel ran directly from eve's timestamps", () => {
      const state = requestTool('call_timed', 'run_workflow');
      eveSpanEvents['call.settled'](
        { outcome: 'completed', completedAtMs: 1_700_000_005_000, durationMs: 2_000 },
        { state },
      );

      const [tool] = ended('gen_ai.execute_tool');
      expect([tool?.start_timestamp, tool?.timestamp]).toEqual([1_700_000_003, 1_700_000_005]);
    });

    it('ends a tool span when the tool ended, with the result eve settles it with', async () => {
      vi.useFakeTimers();
      try {
        const state = requestTool('call_end');
        vi.setSystemTime(1_700_000_002_000);
        await runTool('call_end', async () => 'done');
        vi.setSystemTime(1_700_000_003_000);
        eveSpanEvents['call.settled'](
          { outcome: 'completed', output: 'done', acceptedAtMs: 1_700_000_003_000 },
          { state },
        );

        const [tool] = ended('gen_ai.execute_tool');
        expect(tool?.timestamp).toBe(1_700_000_002);
        expect(tool?.data[GEN_AI_TOOL_CALL_RESULT]).toBe('done');
      } finally {
        vi.useRealTimers();
      }
    });

    it('ends a tool span that eve never settles', async () => {
      vi.useFakeTimers();
      try {
        requestTool('call_unsettled');
        await runTool('call_unsettled', async () => 'done');
        vi.advanceTimersByTime(5000);

        expect(ended('gen_ai.execute_tool')).toHaveLength(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it('opens no second span, and captures no second error, when eve settles a call after its span ended', async () => {
      vi.useFakeTimers();
      const captureException = vi.spyOn(SentryCore, 'captureException');
      try {
        const state = requestTool('call_late');
        await expect(runTool('call_late', () => Promise.reject(new Error('late')))).rejects.toThrow('late');
        vi.advanceTimersByTime(5000);
        settleTool(state, 'failed', { error: new Error('late') });

        expect(ended('gen_ai.execute_tool')).toHaveLength(1);
        expect(captureException).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it('captures a tool error eve settles with under the tool span', async () => {
      let activeSpanId: string | undefined;
      vi.spyOn(SentryCore, 'captureException').mockImplementation(() => {
        activeSpanId = json(getActiveSpan() as Span).span_id;
        return '';
      });
      const state = requestTool('call_trace');
      await runTool('call_trace', async () => 'done');
      settleTool(state, 'failed', { error: new Error('settled failure') });

      expect(activeSpanId).toBe(ended('gen_ai.execute_tool')[0]?.span_id);
    });

    it('captures an error eve sends as a plain value', async () => {
      const captureException = vi.spyOn(SentryCore, 'captureException');
      const state = requestTool('call_primitive');
      await runTool('call_primitive', async () => 'done');
      settleTool(state, 'failed', { error: 'boom' as never });

      expect(captureException).toHaveBeenCalledWith(expect.objectContaining({ message: 'boom' }), expect.anything());
    });

    it('marks a tool whose task was cancelled as cancelled, without capturing it', async () => {
      const captureException = vi.spyOn(SentryCore, 'captureException');
      const state = requestTool('call_task');
      await runTool('call_task', async () => 'done');
      eveSpanEvents['call.settled'](
        { outcome: 'interrupted', reason: 'task-cancelled', error: new Error('Task cancelled') },
        { state },
      );

      expect(ended('gen_ai.execute_tool').map(span => span.status)).toEqual(['cancelled']);
      expect(captureException).not.toHaveBeenCalled();
    });

    it('starts the settle timer over when a tool runs again under the same call id', async () => {
      vi.useFakeTimers();
      try {
        const state = requestTool('call_again');
        vi.setSystemTime(1_700_000_001_000);
        await runTool('call_again', async () => 'first');
        await runTool('call_again', async () => {
          vi.advanceTimersByTime(5000);
          vi.setSystemTime(1_700_000_009_000);
          return 'second';
        });

        expect(ended('gen_ai.execute_tool')).toEqual([]);

        settleTool(state, 'completed', { output: 'second' });
        expect(ended('gen_ai.execute_tool').map(span => span.timestamp)).toEqual([1_700_000_009]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('ends a tool that threw with its error when eve never settles it', async () => {
      vi.useFakeTimers();
      const onSpanEnd = vi.fn();
      setupClient({ integrations: [vercelAIIntegration({ onSpanEnd })] });
      const error = new Error('thrown');
      try {
        requestTool('call_thrown');
        await expect(runTool('call_thrown', () => Promise.reject(error))).rejects.toBe(error);
        vi.advanceTimersByTime(5000);

        expect(ended('gen_ai.execute_tool').map(span => span.status)).toEqual(['internal_error']);
        expect(onSpanEnd).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ type: 'executeTool' }), {
          error,
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it('ends the tool spans that wait for eve to settle them when the provider ends them', async () => {
      requestTool('call_flushed', 'flushed_tool');
      await expect(runTool('call_flushed', () => Promise.reject(new Error('flushed')), 'flushed_tool')).rejects.toThrow(
        'flushed',
      );

      endPendingEveSpans();

      expect(
        ended('gen_ai.execute_tool')
          .filter(span => span.description === 'execute_tool flushed_tool')
          .map(span => span.status),
      ).toEqual(['internal_error']);
    });

    it('marks a tool interrupted for another reason than a cancellation as failed, without capturing it', async () => {
      const captureException = vi.spyOn(SentryCore, 'captureException');
      const state = requestTool('call_step');
      await runTool('call_step', async () => 'done');
      eveSpanEvents['call.settled']({ outcome: 'interrupted', reason: 'step-interrupted' }, { state });

      expect(ended('gen_ai.execute_tool').map(span => span.status)).toEqual(['internal_error']);
      expect(captureException).not.toHaveBeenCalled();
    });

    it('reuses the span when a tool runs twice under the same call id', async () => {
      const state = requestTool('call_twice');
      const spanIds = [
        await runTool('call_twice', async () => json(getActiveSpan() as Span).span_id),
        await runTool('call_twice', async () => json(getActiveSpan() as Span).span_id),
      ];
      settleTool(state, 'completed');

      expect(new Set(spanIds).size).toBe(1);
      expect(ended('gen_ai.execute_tool')).toHaveLength(1);
    });
  });

  it('records no span for a tool call that never ran', () => {
    const state = requestTool('call_denied', 'refund_charge');
    settleTool(state, 'rejected');

    expect(ended('gen_ai.execute_tool')).toEqual([]);
  });

  it('gives an approved tool its span in the request that runs it, after its run ended', async () => {
    const state = startSpan({ name: 'POST /flow (requests)' }, () => {
      startRun();
      const requested = requestTool('call_refund', 'refund_charge');
      settleRun();
      return requested;
    });
    // A restarted process only has what eve kept in the operation's state.
    const resumedState = { get: () => JSON.parse(JSON.stringify(state.get())), set: () => {} };

    let nestedParentId: string | undefined;
    const requestSpanId = await startSpan({ name: 'POST /flow (resumes)' }, async span => {
      await runTool(
        'call_refund',
        async () =>
          startSpan({ name: 'issue-refund' }, nested => {
            nestedParentId = json(nested).parent_span_id;
          }),
        'refund_charge',
      );
      settleTool(resumedState, 'completed', { output: { refunded: true } });
      return json(span).span_id;
    });

    const [tool] = ended('gen_ai.execute_tool');
    expect(tool?.parent_span_id).toBe(requestSpanId);
    expect(tool?.data[GEN_AI_TOOL_CALL_RESULT]).toBe('{"refunded":true}');
    expect(nestedParentId).toBe(tool?.span_id);
    // The input was dropped with the run that requested the tool.
    expect(tool?.data[GEN_AI_TOOL_CALL_ARGUMENTS]).toBeUndefined();
  });

  describe("eve's model call", () => {
    function startModelCall(key: string): void {
      eveSpanEvents['model.call.started']({
        idempotencyKey: key,
        scope: scope(),
        model: { modelId: 'openai/gpt-4o-mini', provider: 'openrouter' },
      });
    }

    it('runs with its generate_content span active', async () => {
      const activeOp = await startSpan({ name: 'POST /flow' }, async () => {
        startModelCall('model:active');
        return runInEveModelCallSpan(EVE_CALL, async () => json(getActiveSpan() as Span).op);
      });

      expect(activeOp).toBe('gen_ai.generate_content');
    });

    it('is made active for one ai call', async () => {
      const results = await startSpan({ name: 'POST /flow' }, async () => {
        startModelCall('model:once');
        return [
          await runInEveModelCallSpan(EVE_CALL, async () => 'first'),
          runInEveModelCallSpan(EVE_CALL, async () => 'second'),
        ];
      });

      expect(results).toEqual(['first', undefined]);
    });

    it('is not made active after it settled', () => {
      const result = startSpan({ name: 'POST /flow' }, () => {
        startModelCall('model:settled');
        eveSpanEvents['model.call.settled']({ idempotencyKey: 'model:settled', scope: scope(), outcome: 'failed' });
        return runInEveModelCallSpan(EVE_CALL, async () => 'ran');
      });

      expect(result).toBeUndefined();
    });

    it('is not made active in another request', () => {
      startSpan({ name: 'POST /one' }, () => startModelCall('model:one'));

      const result = startSpan({ name: 'POST /two' }, () => runInEveModelCallSpan(EVE_CALL, async () => 'ran'));

      expect(result).toBeUndefined();
    });
  });

  it('ends a span it has to drop, through the span hooks', () => {
    for (let run = 0; run < 1000; run++) {
      startRun(`run_fill_${run}`);
    }
    const onSpanEnd = vi.fn();
    setupClient({ integrations: [vercelAIIntegration({ onSpanEnd })] });

    startRun('run_overflow');

    expect(onSpanEnd).toHaveBeenCalledTimes(1);
    expect(onSpanEnd).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ type: 'streamText' }), {});
  });

  it('records no eve spans for a client without eve set up', () => {
    setupClient({}, false);

    startSpan({ name: 'POST /flow' }, () => {
      startRun();
      settleRun();
    });

    expect(endedSpans.map(span => json(span).description)).toEqual(['POST /flow']);
    expect(createSpanFromMessage({ type: 'streamText', event: { ...EVE_CALL, modelId: 'gpt' } }, {})).toBeDefined();
  });

  it('ends a span that started under the eve client when its terminal event comes under another client', () => {
    startRun();
    const run = getEveSpan(runKey(scope()))?.span;
    setupClient({}, false);
    settleRun();

    expect(run?.isRecording()).toBe(false);
    expect(getEveSpan(runKey(scope()))).toBeUndefined();
  });

  it('marks a model call cancelled with its turn as cancelled', () => {
    const cancellation = Object.assign(new Error('The turn was cancelled.'), { name: 'TurnCancelledError' });
    startRun();
    eveSpanEvents['model.call.started']({
      idempotencyKey: 'model:cancelled',
      scope: scope(),
      model: { modelId: 'openai/gpt-4o-mini', provider: 'openrouter' },
    });
    eveSpanEvents['model.call.settled']({
      idempotencyKey: 'model:cancelled',
      scope: scope(),
      outcome: 'failed',
      error: cancellation,
    });

    expect(ended('gen_ai.generate_content').map(span => span.status)).toEqual(['cancelled']);
  });

  it.each(['1.13.2', '1.0.0-rc.10', '0.63.0', undefined])(
    'leaves eve %s to the Vercel AI integration, since its events carry no content',
    frameworkVersion => {
      setupEveSpans({ frameworkVersion });

      startSpan({ name: 'POST /flow' }, () => {
        eveSpanEvents['delivery.consumed']({ sessionId, agentName: 'old-agent' });
        startRun();
        settleRun();
      });

      expect(endedSpans.map(span => json(span).description)).toEqual(['POST /flow']);
      expect(isEveAiSdkCall('streamText', { ...EVE_CALL, functionId: 'old-agent' })).toBe(false);
    },
  );
});
