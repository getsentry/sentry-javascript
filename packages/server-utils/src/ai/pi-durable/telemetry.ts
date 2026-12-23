import type { Scope } from '@sentry/core';
import { getActiveSpan, getCurrentScope, getIsolationScope, getTraceData } from '@sentry/core';
import type { PiTelemetryCarrier, PiTelemetryPropagation, PiTelemetrySpan } from './types';

const SUBMIT_SPAN = 'pi.durable.submit';
const CONVERSATION_ID = 'sentry-conversation-id';
const SUBAGENT = 'sentry-subagent';
// The scope metadata key of a conversation id that the SDK chose. `@sentry/cloudflare` sets it too, for
// the id it gives each `Agent` of Cloudflare's Agents SDK.
const INFERRED_CONVERSATION_ID = 'inferredConversationId';

const carriers = new WeakMap<object, PiTelemetryCarrier>();

const propagation: PiTelemetryPropagation = {
  inject: context => carriers.get(context),
  extract: carrier => createSpan(carrier),
};

/**
 * A pi-telemetry adapter that records nothing. It only carries the Sentry trace of the code that
 * submits an input, the conversation id the app set there, and whether the input is for a subagent, to
 * the task phases that run it: pi-durable stores what `inject()` returns with the submission and its
 * tasks, and gives it back to `extract()` when a phase starts, also after a restart.
 */
export function createPiDurableTelemetry(isSubagent: (conversationId: unknown) => boolean): PiTelemetrySpan {
  return createSpan(undefined, isSubagent);
}

/** The trace that `context`, the context of a task phase, carries from the submission of its input. */
export function getTraceCarrier(context: unknown): PiTelemetryCarrier | undefined {
  const telemetry = (context as { telemetry?: object } | undefined)?.telemetry;
  return telemetry ? carriers.get(telemetry) : undefined;
}

/** The id that the app set with `Sentry.setConversationId()` in the code that submitted the input. */
export function getAppConversationId(carrier: PiTelemetryCarrier | undefined): string | undefined {
  return carrier?.[CONVERSATION_ID];
}

/** Whether the input was submitted to a conversation that a tool call created. */
export function isSubagentInput(carrier: PiTelemetryCarrier | undefined): boolean {
  return !!carrier?.[SUBAGENT];
}

/**
 * Set the conversation id of a phase on its current scope. An input that a tool submits there does not
 * take this id over: an id of the app is on the isolation scope, where the tool can also set another
 * one, and an id of pi-durable belongs to one conversation only.
 */
export function setInferredConversationId(scope: Scope, conversationId: string): void {
  scope.setConversationId(conversationId);
  scope.setSDKProcessingMetadata({ [INFERRED_CONVERSATION_ID]: conversationId });
}

function readAppConversationId(scope: Scope): string | undefined {
  const { conversationId, sdkProcessingMetadata } = scope.getScopeData();
  return conversationId === sdkProcessingMetadata[INFERRED_CONVERSATION_ID] ? undefined : conversationId;
}

function createSpan(
  carrier: PiTelemetryCarrier | undefined,
  isSubagent?: (conversationId: unknown) => boolean,
): PiTelemetrySpan {
  const span: PiTelemetrySpan = {
    propagation,
    // Only a submission runs in the scopes of the code the run belongs to. Every other span starts
    // in the scopes of whatever woke the scheduler.
    startSpan: async (options, callback) =>
      callback(
        createSpan(
          carrier ??
            (options.name === SUBMIT_SPAN
              ? captureCarrier(!!isSubagent?.(options.attributes?.['conversation.id']))
              : undefined),
        ),
      ),
    addLink: () => {},
    addEvent: () => {},
    setAttributes: () => {},
    setStatus: () => {},
  };
  if (carrier) {
    carriers.set(span, carrier);
  }
  return span;
}

function captureCarrier(isSubagent: boolean): PiTelemetryCarrier | undefined {
  // Without a span, the trace is that of the scope, which all code outside a request shares. Runs
  // that have nothing in common would end up in one trace.
  const span = getActiveSpan();
  const { 'sentry-trace': sentryTrace, baggage } = span ? getTraceData({ span }) : {};
  const conversationId = readAppConversationId(getCurrentScope()) ?? readAppConversationId(getIsolationScope());
  return sentryTrace || conversationId || isSubagent
    ? {
        ...(sentryTrace ? { 'sentry-trace': sentryTrace } : {}),
        ...(sentryTrace && baggage ? { baggage } : {}),
        ...(conversationId ? { [CONVERSATION_ID]: conversationId } : {}),
        ...(isSubagent ? { [SUBAGENT]: 'true' } : {}),
      }
    : undefined;
}
