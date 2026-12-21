import { defineIntegration, isObjectLike, setConversationId } from '@sentry/core';
import {
  eveContentHooks,
  type EveModelInput,
  getWaitingEveToolCall,
  setEveModelInput,
  settleEveCall,
  settleEveModelCall,
  startEveCall,
  type WaitingEveToolCall,
} from './integrations/vercel-ai/eve-content';
import { markEveGenAiRecordingDefault } from './integrations/vercel-ai/gen-ai-recording-mode';
import { getEveContentHooks, setEveContentHooks } from './integrations/vercel-ai/vercel-ai-dc-subscriber';

/**
 * The subset of eve's hook context (`HookContext` from `eve/hooks`) this helper reads. Typed
 * structurally rather than importing from `eve`, so the SDK carries no dependency on the framework —
 * the shape is checked at the `defineHook(...)` call site in the user's app instead.
 */
interface EveHookContext {
  session: { id: string };
}

type EveHookHandler = (event: unknown, context: EveHookContext) => void;

interface EveConversationHookOptions {
  /**
   * Derive the Sentry conversation id from the eve hook context. Defaults to the durable session id
   * (`ctx.session.id`), which is stable across every turn of a session and so groups them into one
   * conversation.
   */
  getConversationId?: (context: EveHookContext) => string | null | undefined;
}

/**
 * Builds the hook definition for an eve `agent/hooks/*.ts` file that tags a session's AI spans with
 * a Sentry conversation id, linking every turn of the session in the Agents "Conversations" view.
 *
 * ```ts
 * // agent/hooks/sentry.ts
 * import * as Sentry from '@sentry/node';
 * import { defineHook } from 'eve/hooks';
 *
 * export default defineHook(Sentry.eveConversationHook());
 * ```
 *
 * The id is set on the isolation scope; the default (always-on) `conversationIdIntegration` then
 * stamps `gen_ai.conversation.id` onto the gen_ai spans the Vercel AI instrumentation records for
 * that turn. That indirection is why the id has to be set here and not on the AI call: eve's session
 * id never reaches the AI SDK's telemetry channel, so it can only be attached via the scope.
 *
 * Subscribes to both `turn.started` and `step.started`. Each eve turn is a fresh durable-workflow
 * request with its own isolation scope, and a turn that parks and resumes (approvals, compaction)
 * resumes in yet another request; `turn.started` alone would miss the model calls after a resume.
 * `step.started` fires before every model call, so together they cover each request that produces
 * spans. Re-setting the same id is idempotent, so the overlap is harmless.
 */
export function eveConversationHook(options: EveConversationHookOptions = {}): {
  events: Record<'turn.started' | 'step.started', EveHookHandler>;
} {
  const { getConversationId } = options;

  const setConversationIdFromContext: EveHookHandler = (_event, context) => {
    const conversationId = getConversationId ? getConversationId(context) : context.session.id;
    setConversationId(conversationId);
  };

  return {
    events: {
      'turn.started': setConversationIdFromContext,
      'step.started': setConversationIdFromContext,
    },
  };
}

/**
 * Integration that handles tracing instrumentation of [eve](https://eve.dev) apps.
 */
export const eveIntegration = /* @__PURE__ */ defineIntegration(() => {
  return {
    name: 'Eve' as const,
    setup(client) {
      markEveGenAiRecordingDefault(client);
      setEveContentHooks(client, eveContentHooks);
    },
  };
});

// eve's events reach this file whatever client is current; only a client that set up `eveIntegration()` uses them.
function whenEve<A extends unknown[]>(handler: (...args: A) => void): (...args: A) => void {
  return (...args) => {
    if (getEveContentHooks()) {
      handler(...args);
    }
  };
}

/** eve keeps this per interaction while the session waits for a person, also across requests and processes. */
interface EveInteractionContext {
  state: { get(): unknown; set(value: unknown): void };
}

/**
 * eve provider handlers that keep the model input, tool data and `decide()` data eve sends Sentry's instrumentation
 * file. eve >= 1.14 strips them from AI SDK calls unless the app has an `otel()` policy, so the Vercel AI spans fall
 * back to these. eve sends `decide()` events from 1.15.
 */
export const eveContentEvents = {
  'model.call.started': /* @__PURE__ */ whenEve((event: { idempotencyKey: string; input?: EveModelInput }): void => {
    if (event.input) {
      setEveModelInput(event.input);
    }
  }),
  'model.call.settled': /* @__PURE__ */ whenEve((event: { idempotencyKey: string; content?: unknown }): void => {
    settleEveModelCall(event.content !== undefined);
  }),
  'call.requested': /* @__PURE__ */ whenEve(
    (event: { callId: string; idempotencyKey: string; input?: unknown }): void => {
      startEveCall(event.idempotencyKey, event.input, event.callId);
    },
  ),
  'call.settled': /* @__PURE__ */ whenEve(
    (event: { idempotencyKey: string; outcome?: string; output?: unknown }): void => {
      // An output on a failed call would replace the tool error the span reports.
      settleEveCall(
        event.idempotencyKey,
        event.outcome === 'completed' && event.output !== undefined ? { output: event.output } : undefined,
      );
    },
  ),
  // A call that needs approval is requested in one request and runs in the one that resumes the session.
  'interaction.opened': /* @__PURE__ */ whenEve(
    (event: { call?: { callId: string } }, { state }: EveInteractionContext): void => {
      const call = event.call && getWaitingEveToolCall(event.call.callId);
      if (call) {
        state.set(call);
      }
    },
  ),
  'interaction.settled': /* @__PURE__ */ whenEve((_event: object, { state }: EveInteractionContext): void => {
    const call = state.get() as WaitingEveToolCall | undefined;
    if (call) {
      startEveCall(call.idempotencyKey, call.input, call.toolCallId);
    }
  }),
  'decision.started': /* @__PURE__ */ whenEve((event: { idempotencyKey: string; input?: unknown }): void => {
    // Without input when eve withholds it, so the outputs eve still sends reach the span.
    startEveCall(event.idempotencyKey, isObjectLike(event.input) ? event.input : undefined);
  }),
  'decision.settled': /* @__PURE__ */ whenEve(
    (event: {
      idempotencyKey: string;
      outcome?: string;
      output?: unknown;
      usage?: unknown;
      responseId?: string;
      responseModelId?: string;
    }): void => {
      const answers = isObjectLike(event.output) ? event.output.answers : undefined;
      const cost = isObjectLike(event.usage) ? event.usage.costUsd : undefined;
      // Usage and the response id are not content, so they come even when eve withholds the answers.
      settleEveCall(
        event.idempotencyKey,
        event.outcome === 'completed'
          ? {
              answers,
              usage: event.usage,
              response: { id: event.responseId, modelId: event.responseModelId },
              ...(typeof cost === 'number' && { providerMetadata: { gateway: { cost } } }),
            }
          : undefined,
        answers !== undefined,
      );
    },
  ),
};

/**
 * The eve `tracePolicy` for Sentry's instrumentation file. It always asks for full results, and Sentry filters content
 * when it builds spans, like the other AI integrations do.
 *
 * On eve 1.0.0-rc.10 to 1.13 this also sets the AI SDK's `recordInputs`/`recordOutputs` flags, which `ai` >= 7.0.163
 * enforces. They apply to every AI SDK telemetry integration in the app, so those filter content with their own
 * settings, as eve documents. On eve >= 1.14 only the app's `otel({ tracePolicy })` sets these flags, and this policy
 * decides what eve sends {@link eveContentEvents}.
 */
export function eveTracePolicy(): { emit: true; recordInputs: true; recordOutputs: true } {
  return { emit: true, recordInputs: true, recordOutputs: true };
}
