export { getScopesFromContext } from './utils/contextData';

export { SentryPropagator } from './propagator';
export { SentryTracerProvider } from './tracerProvider';

export { type AsyncLocalStorageLookup, SentryAsyncLocalStorageContextManager } from './asyncLocalStorageContextManager';

export { setOpenTelemetryContextAsyncContextStrategy } from './asyncContextStrategy';
export { registerPrepareSpanScope } from './prepareSpanScope';
