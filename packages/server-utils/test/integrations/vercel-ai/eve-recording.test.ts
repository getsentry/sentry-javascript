import {
  GEN_AI_COST_TOTAL_TOKENS,
  GEN_AI_EMBEDDINGS_INPUT,
  GEN_AI_INPUT_MESSAGES,
  GEN_AI_OUTPUT_MESSAGES,
  GEN_AI_SYSTEM_INSTRUCTIONS,
  GEN_AI_TOOL_CALL_ARGUMENTS,
  GEN_AI_TOOL_CALL_RESULT,
  GEN_AI_TOOL_DEFINITIONS,
  GEN_AI_TOOL_DESCRIPTION,
  GEN_AI_USAGE_INPUT_TOKENS,
} from '@sentry/conventions/attributes';
import { GEN_AI_DECIDE } from '@sentry/conventions/op';
import { type TracingChannel, tracingChannel } from 'node:diagnostics_channel';
import {
  getClient,
  getMainCarrier,
  setCurrentClient,
  type Span,
  spanToStaticSpanJSON,
  startSpan,
  withActiveSpan,
} from '@sentry/core';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { setAsyncLocalStorageAsyncContextStrategy } from '../../../src/async-context';
import { eveContentEvents, eveIntegration } from '../../../src/eve';
import { type EveModelInput, endEveCall } from '../../../src/integrations/vercel-ai/eve-content';
import { markEveGenAiRecordingDefault } from '../../../src/integrations/vercel-ai/gen-ai-recording-mode';
import { registerVercelAiToolTelemetry } from '../../../src/integrations/vercel-ai/vercel-ai-tool-telemetry';
import {
  AI_SDK_TELEMETRY_TRACING_CHANNEL,
  createSpanFromMessage,
  enrichSpanOnEnd,
  fallbackChannelResults,
  subscribeVercelAiTracingChannel,
} from '../../../src/integrations/vercel-ai/vercel-ai-dc-subscriber';
import { getDefaultTestClientOptions, TestClient } from '../../mocks/client';

// eve stamps every AI SDK call with `recordInputs: false`, which the channel subscriber otherwise
// honors over the global default. `eveIntegration()` (via `markEveGenAiRecordingDefault`) flips that so
// content is recorded by default under eve, while explicit settings still win.
type Message = Parameters<typeof createSpanFromMessage>[0];

function setupClient(dataCollection: { genAI?: { inputs?: boolean; outputs?: boolean } } = {}): void {
  const client = new TestClient(
    getDefaultTestClientOptions({
      dsn: 'https://public@dsn.ingest.sentry.io/1337',
      tracesSampleRate: 1,
      dataCollection,
    }),
  );
  setCurrentClient(client);
  client.init();
}

beforeEach(() => {
  getMainCarrier().__SENTRY__ = undefined;
});

afterEach(() => {
  vi.useRealTimers();
  getMainCarrier().__SENTRY__ = undefined;
});

describe('Vercel AI recording under eve', () => {
  // A `generateText` operation carrying input messages and eve's per-call `recordInputs: false`.
  function recordedInputMessages(
    messages: unknown[] = [{ role: 'user', content: 'What is the weather in Paris?' }],
  ): unknown {
    const message = {
      type: 'generateText',
      event: {
        messages,
        recordInputs: false,
      },
    } as Message;
    const span = createSpanFromMessage(message, {});
    return (spanToStaticSpanJSON(span!).data ?? {})[GEN_AI_INPUT_MESSAGES];
  }

  it('honors the per-call recordInputs:false without eve mode', () => {
    setupClient();

    expect(recordedInputMessages()).toBeUndefined();
  });

  it('records inputs by default under eve despite the per-call recordInputs:false', () => {
    setupClient();
    markEveGenAiRecordingDefault(getClient()!);

    expect(recordedInputMessages()).toContain('What is the weather in Paris?');
  });

  it('records no input messages when ai emptied them', () => {
    setupClient();
    markEveGenAiRecordingDefault(getClient()!);

    expect(recordedInputMessages([])).toBeUndefined();
  });

  it.each([
    ['embed', { value: '' }, GEN_AI_EMBEDDINGS_INPUT],
    ['embedMany', { values: [] }, GEN_AI_EMBEDDINGS_INPUT],
    ['experimental_decide', { state: {}, questions: {} }, GEN_AI_INPUT_MESSAGES],
  ])('records no input when ai emptied it on %s', (type, event, attribute) => {
    setupClient();
    markEveGenAiRecordingDefault(getClient()!);

    const message = { type, event: { ...event, recordInputs: false } } as Message;
    const span = createSpanFromMessage(message, {});

    expect(spanToStaticSpanJSON(span!).data?.[attribute]).toBeUndefined();
  });

  it('still honors an explicit dataCollection.genAI opt-out under eve', () => {
    setupClient({ genAI: { inputs: false } });
    markEveGenAiRecordingDefault(getClient()!);

    expect(recordedInputMessages()).toBeUndefined();
  });

  // When `ai` still published the result, eve's per-call `recordOutputs: false` is only its default.
  it('records outputs under eve from a result ai published', () => {
    setupClient();
    markEveGenAiRecordingDefault(getClient()!);

    const message = {
      type: 'languageModelCall',
      event: { modelId: 'gpt-4o-mini', provider: 'openai', recordOutputs: false },
      result: {
        content: [{ type: 'text', text: 'It is sunny in Paris.' }],
        finishReason: { unified: 'stop', raw: 'stop' },
      },
    } as Message;
    const span = createSpanFromMessage(message, {})!;
    enrichSpanOnEnd(span, message);

    expect(spanToStaticSpanJSON(span).data?.[GEN_AI_OUTPUT_MESSAGES]).toContain('It is sunny in Paris.');
  });
});

// eve >= 1.14 strips content from `ai` without an `otel()` policy, but sends it to `Sentry.eveInstrumentation()`.
describe('Vercel AI content from eve events', () => {
  const eveInput = {
    instructions: { content: 'Answer weather questions with get_weather.' },
    messages: [{ role: 'user', content: 'What is the weather in Paris?' }],
    tools: [{ type: 'function', name: 'get_weather', inputSchema: { type: 'object' } }],
  };

  function setupEveClient(dataCollection: { genAI?: { inputs?: boolean } } = {}): void {
    setupClient(dataCollection);
    eveIntegration().setup!(getClient()!);
  }

  function startInvokeAgent(input?: EveModelInput, options: Parameters<typeof createSpanFromMessage>[1] = {}): Span {
    const span = createSpanFromMessage(
      { type: 'streamText', event: { callId: 'call-1', messages: [], recordInputs: false } } as Message,
      options,
    )!;
    if (input) {
      withActiveSpan(span, () => eveContentEvents['model.call.started']({ idempotencyKey: 'model:1', input }));
    }
    return span;
  }

  function startModelCall(invokeAgent: Span, event: Record<string, unknown> = {}): Span {
    return withActiveSpan(invokeAgent, () =>
      createSpanFromMessage(
        {
          type: 'languageModelCall',
          event: { callId: 'call-1', messages: [], recordInputs: false, recordOutputs: false, ...event },
        } as Message,
        {},
      ),
    )!;
  }

  function attributes(span: Span): Record<string, unknown> {
    return spanToStaticSpanJSON(span).data ?? {};
  }

  // A model call whose result `ai` withheld but the telemetry wrapper kept.
  // `outputSent` is whether eve's `model.call.settled` carried the output.
  function recordedModelCall(input?: EveModelInput, outputSent = true): Record<string, unknown> {
    const invokeAgent = startInvokeAgent(input);
    const modelCall = startModelCall(invokeAgent);
    withActiveSpan(invokeAgent, () =>
      eveContentEvents['model.call.settled']({
        idempotencyKey: 'model:1',
        content: outputSent ? [{ type: 'text', text: 'Sunny.' }] : undefined,
      }),
    );
    fallbackChannelResults.set(modelCall, {
      content: [{ type: 'text', text: 'It is sunny in Paris.' }],
      finishReason: { unified: 'stop', raw: 'stop' },
    });

    enrichSpanOnEnd(modelCall, {
      type: 'languageModelCall',
      event: { callId: 'call-1', recordOutputs: false },
    } as Message);

    return attributes(modelCall);
  }

  it('records no eve content for a client without eveIntegration', () => {
    setupEveClient();
    setupClient();
    markEveGenAiRecordingDefault(getClient()!);
    const invokeAgent = startInvokeAgent(eveInput);

    const modelCall = startModelCall(invokeAgent);

    expect(attributes(modelCall)[GEN_AI_INPUT_MESSAGES]).toBeUndefined();
  });

  it('keeps no eve data for a client without eveIntegration', () => {
    setupClient();
    const client = getClient()!;
    const invokeAgent = startInvokeAgent(eveInput);
    eveIntegration().setup!(client);

    const modelCall = startModelCall(invokeAgent);

    expect(attributes(modelCall)[GEN_AI_INPUT_MESSAGES]).toBeUndefined();
  });

  it('records the input eve sent on the model call span when ai stripped it', () => {
    setupEveClient();

    const modelCall = startModelCall(startInvokeAgent(eveInput));

    expect(attributes(modelCall)[GEN_AI_INPUT_MESSAGES]).toBe(JSON.stringify(eveInput.messages));
    expect(attributes(modelCall)[GEN_AI_SYSTEM_INSTRUCTIONS]).toBe(
      JSON.stringify([{ type: 'text', content: 'Answer weather questions with get_weather.' }]),
    );
    expect(attributes(modelCall)[GEN_AI_TOOL_DEFINITIONS]).toBe(JSON.stringify(eveInput.tools));
  });

  it('records the input eve sent on the enclosing invoke_agent span', () => {
    setupEveClient();
    const invokeAgent = startInvokeAgent(eveInput);

    startModelCall(invokeAgent);

    expect(attributes(invokeAgent)[GEN_AI_INPUT_MESSAGES]).toBe(JSON.stringify(eveInput.messages));
  });

  it('records no eve input on an invoke_agent span whose own settings record no inputs', () => {
    setupEveClient();
    const invokeAgent = startInvokeAgent(eveInput, { recordInputs: call => call.type !== 'streamText' });

    const modelCall = startModelCall(invokeAgent);

    expect(attributes(modelCall)[GEN_AI_INPUT_MESSAGES]).toBe(JSON.stringify(eveInput.messages));
    expect(attributes(invokeAgent)[GEN_AI_INPUT_MESSAGES]).toBeUndefined();
  });

  it('records eve input on an invoke_agent span whose own settings record inputs when the model call does not', () => {
    setupEveClient();
    const options = { recordInputs: (call: { type: string }) => call.type !== 'languageModelCall' };
    const invokeAgent = startInvokeAgent(eveInput, options);

    const modelCall = withActiveSpan(invokeAgent, () =>
      createSpanFromMessage(
        {
          type: 'languageModelCall',
          event: { callId: 'call-1', messages: [], recordInputs: false, recordOutputs: false },
        } as Message,
        options,
      ),
    )!;

    expect(attributes(modelCall)[GEN_AI_INPUT_MESSAGES]).toBeUndefined();
    expect(attributes(invokeAgent)[GEN_AI_INPUT_MESSAGES]).toBe(JSON.stringify(eveInput.messages));
  });

  it('keeps the input ai published over the one eve sent', () => {
    setupEveClient();

    const modelCall = startModelCall(startInvokeAgent(eveInput), {
      messages: [{ role: 'user', content: 'From the channel' }],
    });

    expect(attributes(modelCall)[GEN_AI_INPUT_MESSAGES]).toBe(
      JSON.stringify([{ role: 'user', content: 'From the channel' }]),
    );
  });

  it('keeps channel fields eve left undefined', () => {
    setupEveClient();
    const channelTools = [{ type: 'function', name: 'get_weather', inputSchema: { type: 'object' } }];

    const modelCall = startModelCall(startInvokeAgent({ messages: eveInput.messages, tools: undefined }), {
      tools: channelTools,
    });

    expect(attributes(modelCall)[GEN_AI_TOOL_DEFINITIONS]).toBe(JSON.stringify(channelTools));
  });

  it('records no eve input with dataCollection.genAI.inputs off', () => {
    setupEveClient({ genAI: { inputs: false } });
    const invokeAgent = startInvokeAgent(eveInput);

    const modelCall = startModelCall(invokeAgent);

    expect(attributes(modelCall)[GEN_AI_INPUT_MESSAGES]).toBeUndefined();
    expect(attributes(invokeAgent)[GEN_AI_INPUT_MESSAGES]).toBeUndefined();
  });

  it('records outputs with dataCollection.genAI.inputs off when eve sent the call content', () => {
    setupEveClient({ genAI: { inputs: false } });

    const recorded = recordedModelCall(eveInput);

    expect(recorded[GEN_AI_INPUT_MESSAGES]).toBeUndefined();
    expect(recorded[GEN_AI_OUTPUT_MESSAGES]).toBe(
      '[{"role":"assistant","parts":[{"type":"text","content":"It is sunny in Paris."}],"finish_reason":"stop"}]',
    );
  });

  it('drops the input eve sent for a model call that settled without using it', () => {
    setupEveClient();
    const invokeAgent = startInvokeAgent(eveInput);
    withActiveSpan(invokeAgent, () =>
      eveContentEvents['model.call.settled']({ idempotencyKey: 'model:1', content: [] }),
    );

    const modelCall = startModelCall(invokeAgent);

    expect(attributes(modelCall)[GEN_AI_INPUT_MESSAGES]).toBeUndefined();
  });

  it('does not reuse the input eve sent for an earlier model call', () => {
    setupEveClient();
    const invokeAgent = startInvokeAgent(eveInput);
    startModelCall(invokeAgent);

    const retry = startModelCall(invokeAgent);

    expect(attributes(retry)[GEN_AI_INPUT_MESSAGES]).toBeUndefined();
  });

  it('backfills tool descriptions from the tools eve sent', () => {
    setupEveClient();
    const invokeAgent = startInvokeAgent({
      ...eveInput,
      tools: [{ type: 'function', name: 'get_weather', description: 'Get the weather for a city.' }],
    });
    startModelCall(invokeAgent);

    const tool = withActiveSpan(invokeAgent, () =>
      createSpanFromMessage(
        {
          type: 'executeTool',
          event: {
            callId: 'call-1',
            toolCallId: 'call_weather_1',
            toolCall: { toolName: 'get_weather', toolCallId: 'call_weather_1' },
            recordInputs: false,
          },
        } as Message,
        {},
      ),
    )!;

    expect(attributes(tool)[GEN_AI_TOOL_DESCRIPTION]).toBe('Get the weather for a city.');
  });

  it('records no output when eve sent the input but withheld the output', () => {
    setupEveClient();

    const recorded = recordedModelCall(eveInput, false);

    expect(recorded[GEN_AI_INPUT_MESSAGES]).toBeDefined();
    expect(recorded[GEN_AI_OUTPUT_MESSAGES]).toBeUndefined();
  });

  it('records outputs ai withheld when eve sent the call content', () => {
    setupEveClient();

    expect(recordedModelCall(eveInput)[GEN_AI_OUTPUT_MESSAGES]).toContain('It is sunny in Paris.');
  });

  it('honors the per-call recordOutputs:false when eve sent nothing', () => {
    setupEveClient();

    expect(recordedModelCall()[GEN_AI_OUTPUT_MESSAGES]).toBeUndefined();
  });

  it('records no input or output when eve withheld the content from Sentry too', () => {
    setupEveClient();

    const recorded = recordedModelCall({ messages: [] });

    expect(recorded[GEN_AI_INPUT_MESSAGES]).toBeUndefined();
    expect(recorded[GEN_AI_OUTPUT_MESSAGES]).toBeUndefined();
  });

  describe('tool calls', () => {
    const key = 'action:wrun_1:turn_0:call_weather_1';

    // eve runs a turn's tool calls in one request, under one root span.
    function inRequest<T>(callback: (root: Span) => T): T {
      return startSpan({ name: 'POST /.well-known/workflow/v1/flow' }, callback);
    }

    function requestTool(callId = 'call_weather_1', input: unknown = { city: 'Paris' }): void {
      eveContentEvents['call.requested']({ callId, idempotencyKey: `action:wrun_1:turn_0:${callId}`, input });
    }

    function startTool(toolCallId: string): Span {
      return createSpanFromMessage(
        {
          type: 'executeTool',
          event: { toolCallId, toolCall: { toolName: 'get_weather', toolCallId }, recordInputs: false },
        } as Message,
        {},
      )!;
    }

    it('records the arguments eve sent for the tool call', () => {
      setupEveClient();

      const tool = inRequest(() => {
        requestTool();
        return startTool('call_weather_1');
      });

      expect(attributes(tool)[GEN_AI_TOOL_CALL_ARGUMENTS]).toBe('{"city":"Paris"}');
    });

    it('does not reuse the arguments of another tool call', () => {
      setupEveClient();

      const tool = inRequest(() => {
        requestTool();
        return startTool('call_weather_2');
      });

      expect(attributes(tool)[GEN_AI_TOOL_CALL_ARGUMENTS]).toBeUndefined();
    });

    it('does not use the arguments of a tool call with the same id in another request', () => {
      setupEveClient();
      inRequest(() => requestTool('call_0', { city: 'Paris' }));

      const tool = inRequest(() => startTool('call_0'));

      expect(attributes(tool)[GEN_AI_TOOL_CALL_ARGUMENTS]).toBeUndefined();
    });

    it('records no result when ai stripped the output', () => {
      setupEveClient();
      const tool = inRequest(() => {
        requestTool();
        return startTool('call_weather_1');
      });

      enrichSpanOnEnd(tool, {
        type: 'executeTool',
        event: {
          toolCallId: 'call_weather_1',
          toolCall: { toolName: 'get_weather', toolCallId: 'call_weather_1' },
          recordOutputs: false,
        },
        result: { output: undefined },
      } as Message);

      expect(attributes(tool)[GEN_AI_TOOL_CALL_RESULT]).toBeUndefined();
    });

    it('records no arguments when eve withheld them too', () => {
      setupEveClient();

      const tool = inRequest(() => {
        eveContentEvents['call.requested']({ callId: 'call_weather_1', idempotencyKey: key });
        // `ai` strips the arguments to `{}`.
        return createSpanFromMessage(
          {
            type: 'executeTool',
            event: {
              toolCallId: 'call_weather_1',
              toolCall: { toolName: 'get_weather', toolCallId: 'call_weather_1', input: {} },
              recordInputs: false,
            },
          } as Message,
          {},
        )!;
      });

      expect(attributes(tool)[GEN_AI_TOOL_CALL_ARGUMENTS]).toBeUndefined();
    });

    it('keeps the call a span claimed when eve redelivers call.requested', () => {
      setupEveClient();
      const done = vi.fn();

      inRequest(() => {
        requestTool();
        const tool = startTool('call_weather_1');
        requestTool();
        endEveCall(tool, done);
        eveContentEvents['call.settled']({ idempotencyKey: key, outcome: 'completed', output: { condition: 'Sunny' } });
      });

      expect(done).toHaveBeenCalledWith({ output: { condition: 'Sunny' } });
    });

    it('does not restart a tool call eve redelivers after it finished', () => {
      setupEveClient();
      const done = vi.fn();

      const retry = inRequest(() => {
        requestTool();
        const tool = startTool('call_weather_1');
        endEveCall(tool, done);
        eveContentEvents['call.settled']({ idempotencyKey: key, outcome: 'completed', output: { condition: 'Sunny' } });
        requestTool();
        return startTool('call_weather_1');
      });

      expect(attributes(retry)[GEN_AI_TOOL_CALL_ARGUMENTS]).toBeUndefined();
    });

    it('records the output call.settled sends for a tool eve runs through the telemetry integration', async () => {
      setAsyncLocalStorageAsyncContextStrategy();
      setupEveClient();
      subscribeVercelAiTracingChannel(tracingChannel);
      registerVercelAiToolTelemetry();
      const integrations = (globalThis as { AI_SDK_TELEMETRY_INTEGRATIONS?: Record<string, Function>[] })
        .AI_SDK_TELEMETRY_INTEGRATIONS!;
      const telemetry = integrations.at(-1)!;
      onTestFinished(() => {
        integrations.splice(integrations.indexOf(telemetry), 1);
      });
      const endedSpans: Span[] = [];
      getClient()!.on('spanEnd', span => endedSpans.push(span));

      // eve runs the tool itself: `execute` resolves to nothing and `ai` strips the output it reports.
      await inRequest(async () => {
        requestTool();
        await telemetry.executeTool!({
          toolCallId: 'call_weather_1',
          toolCall: { toolName: 'get_weather', toolCallId: 'call_weather_1' },
          recordInputs: false,
          recordOutputs: false,
          execute: async () => undefined,
        });
        telemetry.onToolExecutionEnd!({ toolOutput: { type: 'tool-result', toolCallId: 'call_weather_1' } });
        eveContentEvents['call.settled']({ idempotencyKey: key, outcome: 'completed', output: { condition: 'Sunny' } });
      });

      const tool = endedSpans.find(span => spanToStaticSpanJSON(span).description === 'execute_tool get_weather');
      expect(attributes(tool!)[GEN_AI_TOOL_CALL_ARGUMENTS]).toBe('{"city":"Paris"}');
      expect(attributes(tool!)[GEN_AI_TOOL_CALL_RESULT]).toBe('{"condition":"Sunny"}');
    });

    describe('waiting for call.settled', () => {
      it('hands over the output when call.settled arrives after the span would end', () => {
        setupEveClient();
        const done = vi.fn();

        const waiting = inRequest(() => {
          requestTool();
          const waiting = endEveCall(startTool('call_weather_1'), done);
          eveContentEvents['call.settled']({
            idempotencyKey: key,
            outcome: 'completed',
            output: { condition: 'Sunny' },
          });
          return waiting;
        });

        expect(waiting).toBe(true);
        expect(done).toHaveBeenCalledTimes(1);
        expect(done).toHaveBeenCalledWith({ output: { condition: 'Sunny' } });
      });

      it('hands over the output when call.settled arrived first', () => {
        setupEveClient();
        const done = vi.fn();

        const waiting = inRequest(() => {
          requestTool();
          const tool = startTool('call_weather_1');
          eveContentEvents['call.settled']({
            idempotencyKey: key,
            outcome: 'completed',
            output: { condition: 'Sunny' },
          });
          return endEveCall(tool, done);
        });

        expect(waiting).toBe(true);
        expect(done).toHaveBeenCalledWith({ output: { condition: 'Sunny' } });
      });

      it('stops waiting right away when the tool settles without an output', () => {
        vi.useFakeTimers();
        setupEveClient();
        const done = vi.fn();

        inRequest(() => {
          requestTool();
          endEveCall(startTool('call_weather_1'), done);
          eveContentEvents['call.settled']({ idempotencyKey: key, outcome: 'completed' });
        });

        expect(done).toHaveBeenCalledTimes(1);
        expect(done).toHaveBeenCalledWith(undefined);
      });

      it('hands over no output for a failed tool call', () => {
        setupEveClient();
        const done = vi.fn();

        inRequest(() => {
          requestTool();
          endEveCall(startTool('call_weather_1'), done);
          eveContentEvents['call.settled']({ idempotencyKey: key, outcome: 'failed', output: { condition: 'Sunny' } });
        });

        expect(done).toHaveBeenCalledWith(undefined);
      });

      it('does not wait for a tool call eve did not request', () => {
        setupEveClient();
        const done = vi.fn();

        const waiting = inRequest(() => endEveCall(startTool('call_unknown'), done));

        expect(waiting).toBe(false);
        expect(done).not.toHaveBeenCalled();
      });

      it('gives up without an output when call.settled never arrives', () => {
        vi.useFakeTimers();
        setupEveClient();
        const done = vi.fn();
        inRequest(() => {
          requestTool();
          endEveCall(startTool('call_weather_1'), done);
        });

        vi.advanceTimersByTime(4999);
        expect(done).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);

        expect(done).toHaveBeenCalledTimes(1);
        expect(done).toHaveBeenCalledWith(undefined);
      });
    });
  });

  describe('decide() calls', () => {
    const key = 'decision:1';
    const input = {
      state: 'The server room is on fire',
      questions: { urgent: { type: 'boolean', instructions: 'Is this urgent?' } },
    };
    const result = {
      answers: { urgent: { type: 'boolean', probability: 0.82 } },
      usage: { inputTokens: 11, outputTokens: 1 },
      response: { id: 'decide-1', modelId: 'mock-decider' },
    };

    // What `ai` publishes for a decide call once eve stripped its content.
    const decideEvent = {
      modelId: 'mock-decider',
      state: '',
      questions: {},
      recordInputs: false,
      recordOutputs: false,
    };

    function startDecision(): void {
      eveContentEvents['decision.started']({ idempotencyKey: key, input });
    }

    // eve runs decide() inside a tool, whose span is active for both the event and the `decide` span.
    function inTool<T>(callback: () => T): T {
      return startSpan({ name: 'execute_tool classify_ticket' }, callback);
    }

    function startDecide(): Span {
      return createSpanFromMessage(
        {
          type: 'experimental_decide',
          event: decideEvent,
        } as Message,
        {},
      )!;
    }

    function settleDecision(): void {
      eveContentEvents['decision.settled']({
        idempotencyKey: key,
        outcome: 'completed',
        output: { answers: result.answers },
        usage: result.usage,
        responseId: 'decide-1',
        responseModelId: 'mock-decider',
      });
    }

    it('records the state and questions eve sent', () => {
      setupEveClient();

      const decide = inTool(() => {
        startDecision();
        return startDecide();
      });

      expect(attributes(decide)[GEN_AI_INPUT_MESSAGES]).toBe(
        '[{"type":"evaluation","state":"The server room is on fire","questions":{"urgent":{"type":"noul","instructions":"Is this urgent?"}}}]',
      );
    });

    it('records no eve input with dataCollection.genAI.inputs off', () => {
      setupEveClient({ genAI: { inputs: false } });

      const decide = inTool(() => {
        startDecision();
        return startDecide();
      });

      expect(attributes(decide)[GEN_AI_INPUT_MESSAGES]).toBeUndefined();
    });

    it('does not use a decision that failed before ai started its span', () => {
      setupEveClient();

      const decide = inTool(() => {
        startDecision();
        eveContentEvents['decision.settled']({ idempotencyKey: key });
        return startDecide();
      });

      expect(attributes(decide)[GEN_AI_INPUT_MESSAGES]).toBeUndefined();
    });

    describe('through the ai:telemetry channel', () => {
      let endedSpans: Span[];
      let channel: TracingChannel<object, object>;
      let channelCount = 0;

      // The binding attaches to the async context strategy, which every test replaces, so each test gets a new channel.
      beforeEach(() => {
        setAsyncLocalStorageAsyncContextStrategy();
        setupEveClient();
        channel = tracingChannel(`${AI_SDK_TELEMETRY_TRACING_CHANNEL}:${++channelCount}`);
        subscribeVercelAiTracingChannel(() => channel as never);
        endedSpans = [];
        getClient()!.on('spanEnd', span => endedSpans.push(span));
      });

      it('ends the span with the result decision.settled sends after ai withheld it', async () => {
        await inTool(async () => {
          startDecision();
          await channel.tracePromise(async () => undefined, {
            type: 'experimental_decide',
            event: decideEvent,
          });
          settleDecision();
        });

        const decide = endedSpans.find(span => spanToStaticSpanJSON(span).op === GEN_AI_DECIDE);
        expect(attributes(decide!)[GEN_AI_OUTPUT_MESSAGES]).toBe(
          '[{"type":"evaluation","answers":{"urgent":{"type":"noul","noul":0.82}}}]',
        );
        expect(attributes(decide!)[GEN_AI_USAGE_INPUT_TOKENS]).toBe(11);
      });

      it('ends a tool span with the output call.settled sends after ai stripped it', async () => {
        await inTool(async () => {
          eveContentEvents['call.requested']({
            callId: 'call_weather_1',
            idempotencyKey: 'action:wrun_1:turn_0:call_weather_1',
            input: { city: 'Paris' },
          });
          await channel.tracePromise(async () => ({ output: {} }), {
            type: 'executeTool',
            event: {
              toolCallId: 'call_weather_1',
              toolCall: { toolName: 'get_weather', toolCallId: 'call_weather_1' },
              recordInputs: false,
              recordOutputs: false,
            },
          });
          eveContentEvents['call.settled']({
            idempotencyKey: 'action:wrun_1:turn_0:call_weather_1',
            outcome: 'completed',
            output: { condition: 'Sunny' },
          });
        });

        const tool = endedSpans.find(span => spanToStaticSpanJSON(span).description === 'execute_tool get_weather');
        expect(attributes(tool!)[GEN_AI_TOOL_CALL_ARGUMENTS]).toBe('{"city":"Paris"}');
        expect(attributes(tool!)[GEN_AI_TOOL_CALL_RESULT]).toBe('{"condition":"Sunny"}');
      });

      it('records an empty tool output eve sent', async () => {
        await inTool(async () => {
          eveContentEvents['call.requested']({
            callId: 'call_search_1',
            idempotencyKey: 'action:wrun_1:turn_0:call_search_1',
            input: { query: 'flights' },
          });
          await channel.tracePromise(async () => ({ output: {} }), {
            type: 'executeTool',
            event: {
              toolCallId: 'call_search_1',
              toolCall: { toolName: 'search', toolCallId: 'call_search_1' },
              recordInputs: false,
              recordOutputs: false,
            },
          });
          eveContentEvents['call.settled']({
            idempotencyKey: 'action:wrun_1:turn_0:call_search_1',
            outcome: 'completed',
            output: [],
          });
        });

        const tool = endedSpans.find(span => spanToStaticSpanJSON(span).description === 'execute_tool search');
        expect(attributes(tool!)[GEN_AI_TOOL_CALL_RESULT]).toBe('[]');
      });

      it('ends a tool span when the tool finished, not when call.settled arrived', async () => {
        await inTool(async () => {
          eveContentEvents['call.requested']({
            callId: 'call_weather_1',
            idempotencyKey: 'action:wrun_1:turn_0:call_weather_1',
            input: { city: 'Paris' },
          });
          await channel.tracePromise(async () => ({ output: {} }), {
            type: 'executeTool',
            event: {
              toolCallId: 'call_weather_1',
              toolCall: { toolName: 'get_weather', toolCallId: 'call_weather_1' },
              recordInputs: false,
              recordOutputs: false,
            },
          });
          await new Promise(resolve => setTimeout(resolve, 200));
          eveContentEvents['call.settled']({
            idempotencyKey: 'action:wrun_1:turn_0:call_weather_1',
            outcome: 'completed',
            output: { condition: 'Sunny' },
          });
        });

        const tool = spanToStaticSpanJSON(
          endedSpans.find(span => spanToStaticSpanJSON(span).description === 'execute_tool get_weather')!,
        );
        expect(tool.timestamp! - tool.start_timestamp).toBeLessThan(0.1);
        expect(tool.data?.[GEN_AI_TOOL_CALL_RESULT]).toBe('{"condition":"Sunny"}');
      });

      it('records the answers eve sent for a decision whose input it withheld', async () => {
        await inTool(async () => {
          eveContentEvents['decision.started']({ idempotencyKey: key });
          await channel.tracePromise(async () => undefined, { type: 'experimental_decide', event: decideEvent });
          settleDecision();
        });

        const decide = spanToStaticSpanJSON(endedSpans[0]!);
        expect(decide.data?.[GEN_AI_INPUT_MESSAGES]).toBeUndefined();
        expect(decide.data?.[GEN_AI_OUTPUT_MESSAGES]).toBe(
          '[{"type":"evaluation","answers":{"urgent":{"type":"noul","noul":0.82}}}]',
        );
      });

      it('records the usage eve sent for a decision whose answers it withheld', async () => {
        await inTool(async () => {
          startDecision();
          await channel.tracePromise(async () => undefined, { type: 'experimental_decide', event: decideEvent });
          eveContentEvents['decision.settled']({
            idempotencyKey: key,
            outcome: 'completed',
            usage: { ...result.usage, costUsd: 0.0021 },
          });
        });

        const decide = spanToStaticSpanJSON(endedSpans[0]!);
        expect(decide.data?.[GEN_AI_USAGE_INPUT_TOKENS]).toBe(11);
        expect(decide.data?.[GEN_AI_COST_TOTAL_TOKENS]).toBe(0.0021);
        expect(decide.data?.[GEN_AI_OUTPUT_MESSAGES]).toBeUndefined();
      });

      it('does not wait for decision.settled when the decide call failed', async () => {
        await inTool(async () => {
          startDecision();
          await channel
            .tracePromise(
              async () => {
                throw new Error('Decision model unavailable');
              },
              {
                type: 'experimental_decide',
                event: decideEvent,
              },
            )
            .catch(() => undefined);
        });

        expect(endedSpans.map(span => spanToStaticSpanJSON(span).op)).toEqual([GEN_AI_DECIDE, undefined]);
      });
    });

    describe('waiting for decision.settled', () => {
      it('hands over the result when decision.settled arrives after the span would end', () => {
        setupEveClient();
        const done = vi.fn();

        const waiting = inTool(() => {
          startDecision();
          const waiting = endEveCall(startDecide(), done);
          settleDecision();
          return waiting;
        });

        expect(waiting).toBe(true);
        expect(done).toHaveBeenCalledTimes(1);
        expect(done).toHaveBeenCalledWith(result);
      });

      it('does not wait for a decide call eve did not start', () => {
        setupEveClient();
        const done = vi.fn();

        const waiting = inTool(() => endEveCall(startDecide(), done));

        expect(waiting).toBe(false);
        expect(done).not.toHaveBeenCalled();
      });
    });
  });
});
