import { otel } from 'eve/instrumentation/otel';

// eve >= 1.14.0 ignores the trace policy of `Sentry.eveInstrumentation()` for AI SDK telemetry. Only this process-wide
// policy lets message content reach the SDK in production, where eve withholds it by default.
export default otel({
  tracePolicy: () => ({ emit: true, recordInputs: true, recordOutputs: true }),
});
