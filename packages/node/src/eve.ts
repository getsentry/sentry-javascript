import { flush, getClient, type Integration, setConversationId } from '@sentry/core';
import { _INTERNAL_isServerlessRuntime, flushIfServerless } from '@sentry/core/server';
import {
  endPendingEveSpans,
  eveIntegration,
  eveSpanEvents,
  eveTracePolicy,
  registerEveSpans,
  setupEveSpans,
} from '@sentry/server-utils';
import { init } from './sdk';
import type { NodeOptions } from './types';

/**
 * Options for {@link eveInstrumentation}: every `Sentry.init` option, plus how to derive the
 * conversation id.
 */
export interface EveInstrumentationOptions extends NodeOptions {
  /**
   * Derive the Sentry conversation id from the eve session. Defaults to the durable session id
   * (`session.id`), which is stable across every turn of a session and so groups them into one
   * conversation. Return `null`/`undefined` to skip setting it for a turn.
   */
  getConversationId?: (context: { session: { id: string } }) => string | null | undefined;
}

/**
 * The `defineInstrumentation` provider shape this returns. Typed structurally rather than importing
 * from `eve`, so the SDK carries no dependency on the framework — the shape is checked at the
 * `defineInstrumentation(...)` call site in the user's app instead.
 */
interface EveInstrumentationProvider {
  setup: (context?: { agentName?: string; frameworkVersion?: string }) => void;
  tracePolicy: () => { emit: true; recordInputs: boolean; recordOutputs: boolean };
  flush: () => Promise<void>;
  events: typeof eveSpanEvents & {
    'turn.started': (event: { sessionId: string }) => void;
    'step.attempt.started': (event: { scope: { sessionId: string } }) => void;
  };
}

/**
 * All-in-one Sentry setup for an [eve](https://eve.dev) agent, wired into a single
 * `agent/instrumentation/*.ts` provider file.
 *
 * @example
 * ```ts
 * // agent/instrumentation/sentry.ts
 * import * as Sentry from '@sentry/node';
 * import { defineInstrumentation } from 'eve/instrumentation';
 *
 * export default defineInstrumentation(Sentry.eveInstrumentation({ dsn: '__DSN__' }));
 * ```
 *
 * It:
 * - runs `Sentry.init` with the given options at server startup (`setup`), adding {@link eveIntegration};
 * - on eve >= 1.14, builds the gen_ai spans from the events eve sends this file ({@link eveSpanEvents}): an
 *   `invoke_agent` span per model run (one step and the tools it calls), with `generate_content`, `execute_tool` and
 *   `decide` spans under it. eve sends these events content ({@link eveTracePolicy}), so no `otel()` file is needed.
 *   Content is recorded as `vercelAIIntegration({ recordInputs, recordOutputs })` or `dataCollection.genAI` say, and
 *   the Vercel AI integration skips the `ai` calls eve makes. A tool that waits for approval gets its span where it
 *   runs, in the request that resumes the turn;
 * - on eve < 1.14, leaves tracing to the Vercel AI integration. On eve 1.0.0-rc.10 to 1.13, {@link eveTracePolicy}
 *   also sets the AI SDK's `recordInputs`/`recordOutputs` flags from `vercelAIIntegration({ recordInputs,
 *   recordOutputs })` and `dataCollection.genAI`, and those flags apply to every AI SDK telemetry integration in the app;
 * - tags each AI span with a Sentry conversation id, the eve session id unless `getConversationId` says otherwise.
 */
export function eveInstrumentation(options: EveInstrumentationOptions = {}): EveInstrumentationProvider {
  const { getConversationId, ...initOptions } = options;

  // Sets the conversation id on the scope before the handler starts spans.
  const withConversationId =
    <E, C>(getSessionId: (event: E) => string, handler?: (event: E, context?: C) => void) =>
    (event: E, context?: C): void => {
      const sessionId = getSessionId(event);
      setConversationId(getConversationId ? getConversationId({ session: { id: sessionId } }) : sessionId);
      handler?.(event, context);
    };

  return {
    setup(context) {
      setupEveSpans(context);
      init({ ...initOptions, integrations: withEveIntegration(initOptions.integrations) });
      // Not if an earlier `Sentry.init()` won and its client has no `eveIntegration()`.
      const client = getClient();
      if (client?.getIntegrationByName('Eve')) {
        registerEveSpans(client);
      }
    },
    tracePolicy: eveTracePolicy,
    // eve calls this after every session step; on serverless that can be the last chance to send its spans.
    // `flushIfServerless` leaves Vercel's Node runtime to the SDK's exit hooks, which eve's detached turns outlive.
    async flush() {
      // A long-running server sends tool spans that wait for their result once it arrives; a frozen instance would not.
      if (_INTERNAL_isServerlessRuntime()) {
        endPendingEveSpans();
      }
      await (process.env.VERCEL ? flush(2000) : flushIfServerless());
    },
    events: {
      ...eveSpanEvents,
      'delivery.consumed': withConversationId(event => event.sessionId, eveSpanEvents['delivery.consumed']),
      'turn.started': withConversationId(event => event.sessionId),
      'step.attempt.started': withConversationId(event => event.scope.sessionId),
      'model.started': withConversationId(event => event.scope.sessionId, eveSpanEvents['model.started']),
    },
  };
}

function withEveIntegration(integrations: NodeOptions['integrations']): NodeOptions['integrations'] {
  const eve = eveIntegration();
  if (typeof integrations === 'function') {
    return (defaults: Integration[]) => [...integrations(defaults), eve];
  }
  return [...(integrations ?? []), eve];
}
