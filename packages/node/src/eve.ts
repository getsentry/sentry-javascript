import { flush, type Integration, setConversationId } from '@sentry/core';
import { flushIfServerless } from '@sentry/core/server';
import { endWaitingEveCalls, eveContentEvents, eveIntegration, eveTracePolicy } from '@sentry/server-utils';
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
  setup: () => void;
  flush: () => Promise<void>;
  tracePolicy: () => { emit: true; recordInputs: boolean; recordOutputs: boolean };
  events: {
    'turn.started': (event: { sessionId: string }) => void;
    'step.attempt.started': (event: { scope: { sessionId: string } }) => void;
    'model.started': (event: { scope: { sessionId: string } }) => void;
  } & typeof eveContentEvents;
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
 * - asks eve for full gen_ai results ({@link eveTracePolicy}); Sentry filters content by `dataCollection.genAI`
 *   when it builds spans. On eve 1.0.0-rc.10 to 1.13 this also sets the AI SDK's `recordInputs`/`recordOutputs` flags,
 *   which apply to every AI SDK telemetry integration in the app;
 * - on eve >= 1.14, which strips content from AI SDK calls, records model input and tool data from the events eve
 *   sends this file ({@link eveContentEvents}), and `decide()` data from eve 1.15;
 * - tags each turn's AI spans with a Sentry conversation id via `turn.started` and `step.attempt.started`
 *   (eve < 0.84) / `model.started` (eve >= 0.84) events — the instrumentation-provider equivalent of `eveConversationHook`. Provider event handlers
 *   receive the session id on the event (`event.sessionId` / `event.scope.sessionId`), unlike hook
 *   handlers, which read it from their context.
 *
 * eve 1.14 sends no events for its own `decide()` calls, so their content and usage need eve 1.15 or an
 * `agent/instrumentation/otel.ts` file that allows content. That file also applies to other telemetry destinations,
 * AI Gateway transcripts and eve's workflow data retention.
 */
export function eveInstrumentation(options: EveInstrumentationOptions = {}): EveInstrumentationProvider {
  const { getConversationId, ...initOptions } = options;

  const setConversationIdFromSession = (sessionId: string): void => {
    setConversationId(getConversationId ? getConversationId({ session: { id: sessionId } }) : sessionId);
  };

  return {
    setup() {
      init({ ...initOptions, integrations: withEveIntegration(initOptions.integrations) });
    },
    // eve calls this after every session step; on serverless that can be the last chance to send its spans.
    // `flushIfServerless` leaves Vercel's Node runtime to the SDK's exit hooks, which eve's detached turns outlive.
    async flush() {
      endWaitingEveCalls();
      await (process.env.VERCEL ? flush(2000) : flushIfServerless());
    },
    tracePolicy: eveTracePolicy,
    events: {
      'turn.started': event => setConversationIdFromSession(event.sessionId),
      'step.attempt.started': event => setConversationIdFromSession(event.scope.sessionId),
      'model.started': event => setConversationIdFromSession(event.scope.sessionId),
      ...eveContentEvents,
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
