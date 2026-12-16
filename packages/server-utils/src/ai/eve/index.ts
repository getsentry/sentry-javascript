import {
  GEN_AI_AGENT_NAME,
  GEN_AI_FUNCTION_ID,
  GEN_AI_INPUT_MESSAGES,
  GEN_AI_OUTPUT_MESSAGES,
  GEN_AI_PROVIDER_NAME,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_RESPONSE_FINISH_REASONS,
  GEN_AI_RESPONSE_ID,
  GEN_AI_RESPONSE_MODEL,
  GEN_AI_RESPONSE_STREAMING,
  GEN_AI_TOOL_DEFINITIONS,
  VERCEL_AI_SETTINGS_CONTEXT_KEY_BASE,
} from '@sentry/conventions/attributes';
import type { Client, SpanAttributes } from '@sentry/core';
import { _INTERNAL_safeDateNow, getActiveSpan, isObjectLike, parseSemver, stringify } from '@sentry/core';
import { getEvaluationInputMessages, getEvaluationOutputMessages } from '../core/decide';
import {
  getEveAiSdkHooks,
  isEveEventSpansEnabled,
  setEveAiSdkHooks,
  setEveEventSpansEnabled,
} from '../../integrations/vercel-ai/eve-hooks';
import {
  buildInputMessageAttributes,
  getContextAttributes,
  toDecideState,
} from '../../integrations/vercel-ai/messages';
import {
  addEveFunctionId,
  addPendingDecision,
  clearModelCallSpan,
  endEveSpan,
  getEveRecording,
  getEveSpan,
  isEveAiSdkCall,
  removePendingDecision,
  runInEveModelCallSpan,
  runKey,
  setModelCallSpan,
  startEveSpan,
} from './spans';
import { requestToolCall, runInEveToolSpan, settleToolCall } from './tools';
import type { EveToolCallSettled, EveToolCallState } from './tools';
import type { EveContentPart, EveHandlerContext, EveModelInput, EveScope, EveUsage } from './types';
import { addUsage, getOutcomeStatus, getUsageAttributes, setModelOutput } from './utils';

export { endPendingEveSpans, isEveAiSdkCall, runInEveModelCallSpan } from './spans';
export { runInEveToolSpan } from './tools';

/**
 * Called from the provider's `setup` with the context eve passes it. eve sends content in its events from 1.14; on
 * older versions the handlers do nothing and the Vercel AI integration traces eve's `ai` calls.
 */
export function setupEveSpans(context: { agentName?: string; frameworkVersion?: string } | undefined): void {
  const { major = 0, minor = 0 } = parseSemver(context?.frameworkVersion ?? '');
  const enabled = major > 1 || (major === 1 && minor >= 14);
  setEveEventSpansEnabled(enabled);
  // A durable step replayed in a fresh process can call `ai` before any event names the agent.
  if (enabled) {
    addEveFunctionId(context?.agentName);
  }
}

/**
 * Set eve spans up for a client that has `eveIntegration()`, from `Sentry.eveInstrumentation()`. Start events do
 * nothing for other clients.
 */
export function registerEveSpans(client: Client): void {
  setEveAiSdkHooks(client, { isEveAiSdkCall, runInEveModelCallSpan, runInEveToolSpan });
}

/** Start events: only for the current client, if it set eve up. */
function whenEnabled<E>(
  handler: (event: E, context: EveHandlerContext) => void,
): (event: E, context?: EveHandlerContext) => void {
  return (event, context = {}) => {
    if (isEveEventSpansEnabled() && getEveAiSdkHooks()) {
      handler(event, context);
    }
  };
}

/** Terminal events: for whatever span is open for them, whichever client is current now. */
function withContext<E>(
  handler: (event: E, context: EveHandlerContext) => void,
): (event: E, context?: EveHandlerContext) => void {
  return (event, context = {}) => handler(event, context);
}

function learnAgentName(event: { sessionId: string; agentName?: string }): void {
  addEveFunctionId(event.agentName);
}

function isToolCallState(value: unknown): value is EveToolCallState {
  return (
    isObjectLike(value) &&
    typeof value.callId === 'string' &&
    typeof value.toolName === 'string' &&
    typeof value.requestedAt === 'number' &&
    isObjectLike(value.scope)
  );
}

function runtimeContextAttributes(runtimeContext: unknown): SpanAttributes {
  return getContextAttributes(runtimeContext, VERCEL_AI_SETTINGS_CONTEXT_KEY_BASE);
}

/**
 * eve provider handlers that build `gen_ai` spans from eve's instrumentation events: an `invoke_agent` span per model
 * run (one step and the tools it calls), with a `generate_content` span per model call, an `execute_tool` span per
 * tool call and a `decide` span per `decide()` call. Every span starts and ends in the request that runs its work.
 */
export const eveSpanEvents = /* @__PURE__ */ createEveSpanEvents();

function createEveSpanEvents() {
  return {
    // Both precede eve's `ai` calls in a request, and carry the agent name eve passes `ai` as `functionId`.
    'session.started': whenEnabled(learnAgentName),
    'delivery.consumed': whenEnabled(learnAgentName),

    'model.started': whenEnabled(
      (event: {
        scope: EveScope;
        operation?: { modelId?: string; operationId?: string; provider?: string };
        runtimeContext?: unknown;
      }) => {
        const { functionId } = event.scope;
        addEveFunctionId(functionId);
        const { modelId, operationId, provider } = event.operation ?? {};
        const call = {
          type: 'streamText' as const,
          event: { functionId, modelId, provider, operationId, runtimeContext: event.runtimeContext },
        };
        startEveSpan(runKey(event.scope), 'invoke_agent', functionId ? `invoke_agent ${functionId}` : 'invoke_agent', {
          call,
          recording: getEveRecording(call),
          attributes: {
            ...runtimeContextAttributes(event.runtimeContext),
            [GEN_AI_AGENT_NAME]: functionId,
            [GEN_AI_FUNCTION_ID]: functionId,
            [GEN_AI_REQUEST_MODEL]: modelId,
            [GEN_AI_PROVIDER_NAME]: provider,
            [GEN_AI_RESPONSE_STREAMING]: operationId ? operationId.startsWith('ai.stream') : undefined,
          },
        });
      },
    ),

    'model.settled': withContext((event: { scope: EveScope; outcome: string; error?: unknown }) => {
      endEveSpan(runKey(event.scope), { status: getOutcomeStatus(event.outcome, event.error), error: event.error });
    }),

    'model.retried': withContext((event: { scope: EveScope; error?: unknown }) => {
      endEveSpan(runKey(event.scope), { status: 'internal_error', error: event.error });
    }),

    'model.call.started': whenEnabled(
      (event: {
        idempotencyKey: string;
        scope: EveScope;
        model: { modelId: string; provider: string };
        input?: EveModelInput;
        runtimeContext?: unknown;
      }) => {
        const call = {
          type: 'languageModelCall' as const,
          event: {
            functionId: event.scope.functionId,
            modelId: event.model.modelId,
            provider: event.model.provider,
            ...event.input,
            runtimeContext: event.runtimeContext,
          },
        };
        const recording = getEveRecording(call);
        const run = getEveSpan(runKey(event.scope));
        const input = recording.recordInputs && event.input ? buildInputMessageAttributes({ ...event.input }) : {};
        const { span } = startEveSpan(
          event.idempotencyKey,
          'generate_content',
          `generate_content ${event.model.modelId}`,
          {
            call,
            recording,
            parentSpan: run?.span ?? getActiveSpan(),
            attributes: {
              ...runtimeContextAttributes(event.runtimeContext),
              [GEN_AI_REQUEST_MODEL]: event.model.modelId,
              [GEN_AI_PROVIDER_NAME]: event.model.provider,
              ...input,
              [GEN_AI_TOOL_DEFINITIONS]:
                recording.recordInputs && Array.isArray(event.input?.tools) ? stringify(event.input.tools) : undefined,
            },
          },
        );
        // The run's input is what its first model call got, if the run records inputs.
        if (run?.recording.recordInputs && !run.inputRecorded && input[GEN_AI_INPUT_MESSAGES]) {
          run.span.setAttributes(input);
          run.inputRecorded = true;
        }
        setModelCallSpan(span);
      },
    ),

    'model.call.settled': withContext(
      (event: {
        idempotencyKey: string;
        scope: EveScope;
        outcome: string;
        error?: unknown;
        content?: readonly EveContentPart[];
        usage?: EveUsage;
        providerMetadata?: unknown;
        finishReason?: string;
        responseId?: string;
        responseModelId?: string;
      }) => {
        const call = getEveSpan(event.idempotencyKey);
        if (!call) {
          return;
        }
        clearModelCallSpan(call.span);
        if (event.outcome === 'completed') {
          const usage = getUsageAttributes(event.usage, event.providerMetadata);
          call.span.setAttributes({
            ...usage,
            [GEN_AI_RESPONSE_ID]: event.responseId,
            [GEN_AI_RESPONSE_MODEL]: event.responseModelId,
            [GEN_AI_RESPONSE_FINISH_REASONS]: event.finishReason ? stringify([event.finishReason]) : undefined,
          });
          const run = getEveSpan(runKey(event.scope));
          if (run) {
            addUsage(run.span, usage);
          }
          if (event.content && call.recording.recordOutputs) {
            setModelOutput(call.span, event.content, event.finishReason);
          }
          // The run's output is what its last model call returned.
          if (event.content && run?.recording.recordOutputs) {
            setModelOutput(run.span, event.content, event.finishReason);
          }
        }
        endEveSpan(event.idempotencyKey, { status: getOutcomeStatus(event.outcome, event.error), error: event.error });
      },
    ),

    'call.requested': whenEnabled(
      (
        event: { scope: EveScope; callId: string; toolName: string; input?: unknown; startedAtMs?: number },
        { state },
      ) => {
        const run = getEveSpan(runKey(event.scope));
        const requestedAt = event.startedAtMs ?? _INTERNAL_safeDateNow();
        if (run && event.input !== undefined) {
          (run.toolInputs ??= new Map()).set(event.callId, event.input);
        }
        requestToolCall(event.callId, {
          toolName: event.toolName,
          scope: event.scope,
          requestedAt,
          contextAttributes: run ? runtimeContextAttributes(run.call.event.runtimeContext) : {},
        });
        // `call.settled` has no call id, and arrives in another process when the tool waited for approval.
        const toolCallState: EveToolCallState = {
          callId: event.callId,
          toolName: event.toolName,
          scope: event.scope,
          requestedAt,
        };
        state?.set(toolCallState);
      },
    ),

    'call.settled': withContext((event: EveToolCallSettled, { state }) => {
      const requested = state?.get();
      if (isToolCallState(requested)) {
        settleToolCall(requested, event);
      }
    }),

    'decision.started': whenEnabled(
      (event: {
        idempotencyKey: string;
        model: { modelId: string; provider?: string };
        input?: { state: unknown; questions: unknown };
      }) => {
        addPendingDecision(event.idempotencyKey, event.model.modelId);
        const call = {
          type: 'experimental_decide' as const,
          event: { modelId: event.model.modelId, provider: event.model.provider, ...event.input },
        };
        const recording = getEveRecording(call);
        startEveSpan(event.idempotencyKey, 'decide', `decide ${event.model.modelId}`, {
          call,
          recording,
          attributes: {
            [GEN_AI_REQUEST_MODEL]: event.model.modelId,
            [GEN_AI_PROVIDER_NAME]: event.model.provider,
            [GEN_AI_INPUT_MESSAGES]:
              recording.recordInputs && event.input
                ? getEvaluationInputMessages({
                    state: toDecideState(event.input.state),
                    questions: event.input.questions,
                  })
                : undefined,
          },
        });
      },
    ),

    // `refused` is the model declining to answer, not a failure.
    'decision.settled': withContext(
      (event: {
        idempotencyKey: string;
        outcome: string;
        output?: unknown;
        usage?: EveUsage;
        responseId?: string;
        responseModelId?: string;
      }) => {
        removePendingDecision(event.idempotencyKey);
        const answers = isObjectLike(event.output) ? event.output.answers : undefined;
        const recordOutputs = getEveSpan(event.idempotencyKey)?.recording.recordOutputs;
        endEveSpan(event.idempotencyKey, {
          status: getOutcomeStatus(event.outcome),
          attributes: {
            ...getUsageAttributes(event.usage),
            [GEN_AI_RESPONSE_ID]: event.responseId,
            [GEN_AI_RESPONSE_MODEL]: event.responseModelId,
            [GEN_AI_OUTPUT_MESSAGES]:
              recordOutputs && answers !== undefined ? getEvaluationOutputMessages(answers) : undefined,
          },
        });
      },
    ),
  };
}
