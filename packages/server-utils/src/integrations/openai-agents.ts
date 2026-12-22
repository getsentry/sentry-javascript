import {
  ERROR_TYPE,
  GEN_AI_AGENT_NAME,
  GEN_AI_CONVERSATION_ID,
  GEN_AI_OPERATION_NAME,
  GEN_AI_PIPELINE_NAME,
  GEN_AI_TOOL_CALL_ARGUMENTS,
  GEN_AI_TOOL_CALL_RESULT,
  GEN_AI_TOOL_DESCRIPTION,
  GEN_AI_TOOL_NAME,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { GEN_AI_EXECUTE_TOOL, GEN_AI_INVOKE_AGENT } from '@sentry/conventions/op';
import type { IntegrationFn, Span, SpanAttributes } from '@sentry/core';
import {
  captureException,
  defineIntegration,
  getActiveSpan,
  getCurrentScope,
  getIsolationScope,
  isError,
  startInactiveSpan,
  stringify,
  withActiveSpan,
} from '@sentry/core';
import { GEN_AI_TOOL_CALL_ID_ATTRIBUTE } from '../ai/core/gen-ai-attributes';
import type { GenAiOptions } from '../ai/core/utils';
import { getErrorStatus, getRequestSignal, isCallerAbort, resolveAIRecordingOptions } from '../ai/core/utils';
import { CHANNELS } from '../orchestrion/channels';
import { openaiAgentsModuleNames } from '../orchestrion/config/openai-agents';
import { invokeOrchestrionInstrumentation } from '../orchestrion/instrumentation';
import type { OrchestrionChannelContext } from '../orchestrion/types';
import { bindTracingChannelToSpan, safeChannelCallback } from '../tracing-channel';
import * as diagnosticsChannel from '../utils/diagnosticsChannel';

interface Agent {
  name: string;
}

interface Runner {
  config: { workflowName?: string; groupId?: string };
  on(event: 'agent_handoff', listener: (context: unknown, from: Agent, to: Agent) => void): void;
}

interface ToolInvocation {
  tool: { name: string; description?: string };
  /** The arguments of the call as the JSON string that the model wrote. */
  input: string;
  details?: ToolDetails;
}

interface ToolDetails {
  toolCall?: { callId?: string };
  signal?: AbortSignal;
}

const ORIGIN = 'auto.ai.openai_agents';
const DEFAULT_WORKFLOW_NAME = 'Agent workflow';

/** The tool did not throw these: it was too slow, or the model gave it invalid arguments. */
const ERROR_TYPES_WITHOUT_CAPTURE = /* @__PURE__ */ new Set(['ToolTimeoutError', 'InvalidToolInputError']);

/** The span of each active run, with the span of the agent that took over in its last handoff. */
const agentRuns = /* @__PURE__ */ new WeakMap<Span, Span | undefined>();

/** The abort signal of the caller, for the span of each run and tool. */
const abortSignals = /* @__PURE__ */ new WeakMap<Span, AbortSignal | undefined>();

const _openAIAgentsIntegration = ((options: GenAiOptions = {}) => {
  return {
    name: 'OpenAIAgents',
    setup(client) {
      invokeOrchestrionInstrumentation(client, openaiAgentsModuleNames, instrumentOpenAIAgents, [options]);

      // The span of the run stays the active one after a handoff, as the async context of a run cannot change midway.
      client.on('prepareSpanScope', spanScope => {
        const agentSpan = spanScope.parentSpan && agentRuns.get(spanScope.parentSpan);
        // `ignoreSpans` can drop the span of an agent, and would drop its children with it.
        if (agentSpan?.isRecording()) {
          spanScope.parentSpan = agentSpan;
        }
      });
    },
  };
}) satisfies IntegrationFn;

function instrumentOpenAIAgents(options: GenAiOptions): void {
  instrumentRuns();
  instrumentTools(options);
}

function instrumentRuns(): void {
  const observedRunners = new WeakSet<Runner>();

  const { channel } = bindTracingChannelToSpan(
    diagnosticsChannel.tracingChannel<OrchestrionChannelContext>(CHANNELS.OPENAI_AGENTS_RUN),
    data => {
      const runner = data.self as Runner;
      if (!observedRunners.has(runner)) {
        observedRunners.add(runner);
        runner.on('agent_handoff', (_context, _from, to) => safeChannelCallback(() => handOff(to)));
      }

      // A resumed run continues with the agent of its `RunState`, which can differ from the agent passed.
      const [agent, input] = data.arguments as [Agent, { currentAgent?: Agent } | undefined];
      const { workflowName } = runner.config;
      const span = startAgentSpan(input?.currentAgent ?? agent, {
        [GEN_AI_CONVERSATION_ID]: getConversationId(data),
        [GEN_AI_PIPELINE_NAME]: workflowName === DEFAULT_WORKFLOW_NAME ? undefined : workflowName,
      });
      agentRuns.set(span, undefined);
      abortSignals.set(span, getRequestSignal(data.arguments[2]));
      return span;
    },
    {
      // A streamed run returns its result before the agents did their work.
      deferSpanEnd: ({ data, end }) => {
        const completed = (data.result as { completed?: Promise<void> } | undefined)?.completed;
        completed?.then(() => end(), end);
        return !!completed;
      },
      beforeSpanEnd: (span, data) => {
        const signal = getRequestSignal(data.arguments[2]);
        const agentSpan = agentRuns.get(span);
        agentRuns.delete(span);
        if ('error' in data || isCallerAbort(signal)) {
          // Replaces the message of the error, which can contain what a tool or the model received.
          span.setStatus(getErrorStatus(signal));
          agentSpan?.setStatus(getErrorStatus(signal));
        }
        agentSpan?.end();
      },
    },
  );

  // This runs in the async context of the run, so the scope is its own and gives the id to all its spans.
  channel.start.subscribe(message => {
    const scope = getCurrentScope();
    // An id from `Sentry.setConversationId()` or from an outer run wins.
    if (!scope.getScopeData().conversationId && !getIsolationScope().getScopeData().conversationId) {
      scope.setConversationId(getConversationId(message as OrchestrionChannelContext));
    }
  });
}

function getConversationId(data: OrchestrionChannelContext): string | undefined {
  const [, input, options] = data.arguments as [
    Agent,
    { _conversationId?: string } | undefined,
    { conversationId?: string } | undefined,
  ];
  // A run that resumes from its `RunState`, for example after an approval, stays in the conversation of that state.
  return options?.conversationId ?? input?._conversationId ?? (data.self as Runner).config.groupId;
}

function instrumentTools(options: GenAiOptions): void {
  // Keyed by the tool call of the model.
  const attempts = new WeakMap<object, OrchestrionChannelContext>();

  diagnosticsChannel
    .tracingChannel<OrchestrionChannelContext>(CHANNELS.OPENAI_AGENTS_TOOL_ATTEMPT)
    .start.subscribe(message => {
      const attempt = message as OrchestrionChannelContext;
      const toolCall = (attempt.arguments[2] as ToolDetails | undefined)?.toolCall;
      if (toolCall) {
        attempts.set(toolCall, attempt);
      }
    });

  bindTracingChannelToSpan(
    diagnosticsChannel.tracingChannel<OrchestrionChannelContext>(CHANNELS.OPENAI_AGENTS_TOOL),
    data => {
      const { tool, input, details } = data.arguments[0] as ToolInvocation;
      const runSpan = getActiveSpan();
      const span = startInactiveSpan({
        name: `execute_tool ${tool.name}`,
        op: GEN_AI_EXECUTE_TOOL,
        attributes: {
          [SENTRY_ORIGIN]: ORIGIN,
          [GEN_AI_OPERATION_NAME]: 'execute_tool',
          [GEN_AI_TOOL_NAME]: tool.name,
          [GEN_AI_TOOL_DESCRIPTION]: tool.description,
          [GEN_AI_TOOL_CALL_ID_ATTRIBUTE]: details?.toolCall?.callId,
          [GEN_AI_TOOL_CALL_ARGUMENTS]: resolveAIRecordingOptions(options).recordInputs ? input : undefined,
        },
      });
      // Older versions of the SDK do not pass the signal of the run to its tools.
      abortSignals.set(span, details?.signal ?? (runSpan && abortSignals.get(runSpan)));
      return span;
    },
    {
      beforeSpanEnd: (span, data) => {
        const { details } = data.arguments[0] as ToolInvocation;
        const attempt = details?.toolCall && attempts.get(details.toolCall);
        const signal = abortSignals.get(span);
        const errorType = attempt && getToolErrorType(attempt, signal);
        if (errorType) {
          span.setAttribute(ERROR_TYPE, errorType);
        }
        if (errorType || 'error' in data) {
          span.setStatus(getErrorStatus(signal));
        }
        if (!('result' in data)) {
          return;
        }
        if (errorType && !signal?.aborted && !ERROR_TYPES_WITHOUT_CAPTURE.has(errorType)) {
          // The SDK gave the error to the model as the result, so the error handlers of the app never see it.
          withActiveSpan(span, () => captureException(attempt.error, { mechanism: { handled: true, type: ORIGIN } }));
        }
        if (resolveAIRecordingOptions(options).recordOutputs) {
          span.setAttribute(GEN_AI_TOOL_CALL_RESULT, stringify(data.result));
        }
      },
    },
  );
}

function getToolErrorType(attempt: OrchestrionChannelContext, signal: AbortSignal | undefined): string | undefined {
  // The runner gives a tool with a timeout a signal of its own, and does not wait for the tool after it.
  if ((attempt.arguments[2] as ToolDetails).signal?.aborted && !signal?.aborted) {
    return 'ToolTimeoutError';
  }
  if ('error' in attempt) {
    return isError(attempt.error) ? attempt.error.name : 'unknown';
  }
  return undefined;
}

function startAgentSpan({ name }: Agent, attributes?: SpanAttributes, parentSpan?: Span): Span {
  return startInactiveSpan({
    name: `invoke_agent ${name}`,
    op: GEN_AI_INVOKE_AGENT,
    parentSpan,
    attributes: {
      [SENTRY_ORIGIN]: ORIGIN,
      [GEN_AI_OPERATION_NAME]: 'invoke_agent',
      [GEN_AI_AGENT_NAME]: name,
      ...attributes,
    },
  });
}

function handOff(agent: Agent): void {
  const runSpan = getActiveSpan();
  if (!runSpan || !agentRuns.has(runSpan)) {
    return;
  }
  agentRuns.get(runSpan)?.end();
  // Without this, the previous agent would become the parent of the next one.
  agentRuns.set(runSpan, undefined);
  agentRuns.set(runSpan, startAgentSpan(agent, undefined, runSpan));
}

/**
 * Adds tracing for agent runs, handoffs and function tool calls made with the OpenAI Agents SDK (`@openai/agents`
 * >=0.5.0 <1). The model calls of an agent are nested in its span when their client is traced too, for example by
 * `openAIIntegration`. Runs with the same `conversationId`, or `groupId` on their `Runner`, share a conversation.
 *
 * Errors that a tool throws are reported when the SDK gives them to the model instead of the app. Tool arguments and
 * results are recorded according to `dataCollection.genAI`, unless `recordInputs` or `recordOutputs` is set.
 *
 * Requires the Sentry runtime hook (`--import`) or a Sentry bundler plugin.
 */
export const openAIAgentsIntegration = /* @__PURE__ */ defineIntegration(_openAIAgentsIntegration);
