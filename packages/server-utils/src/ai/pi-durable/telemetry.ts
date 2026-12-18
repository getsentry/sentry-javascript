import { getActiveSpan, getTraceData } from '@sentry/core';
import type { PiTelemetryCarrier, PiTelemetryPropagation, PiTelemetrySpan } from './types';

const SUBMIT_SPAN = 'pi.durable.submit';

const carriers = new WeakMap<object, PiTelemetryCarrier>();

const propagation: PiTelemetryPropagation = {
  inject: context => carriers.get(context),
  extract: carrier => createSpan(carrier),
};

/**
 * A pi-telemetry adapter that records nothing. It only carries the Sentry trace of the code that
 * submits an input to the task phases that run it: pi-durable stores what `inject()` returns with
 * the submission and its tasks, and gives it back to `extract()` when a phase starts, also after a
 * restart.
 */
export const piDurableTelemetry = /* @__PURE__ */ createSpan(undefined);

/** The trace that `context`, the context of a task phase, carries from the submission of its input. */
export function getTraceCarrier(context: unknown): PiTelemetryCarrier | undefined {
  const telemetry = (context as { telemetry?: object } | undefined)?.telemetry;
  return telemetry ? carriers.get(telemetry) : undefined;
}

function createSpan(carrier: PiTelemetryCarrier | undefined): PiTelemetrySpan {
  const span: PiTelemetrySpan = {
    propagation,
    // Only a submission runs in the scopes of the code the run belongs to. Every other span starts
    // in the scopes of whatever woke the scheduler.
    startSpan: async (options, callback) =>
      callback(createSpan(carrier ?? (options.name === SUBMIT_SPAN ? captureCarrier() : undefined))),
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

function captureCarrier(): PiTelemetryCarrier | undefined {
  // Without a span, the trace is that of the scope, which all code outside a request shares. Runs
  // that have nothing in common would end up in one trace.
  const span = getActiveSpan();
  const { 'sentry-trace': sentryTrace, baggage } = span ? getTraceData({ span }) : {};
  return sentryTrace ? { 'sentry-trace': sentryTrace, ...(baggage ? { baggage } : {}) } : undefined;
}
