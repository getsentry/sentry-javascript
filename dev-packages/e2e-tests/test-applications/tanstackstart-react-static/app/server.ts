import handler, { createServerEntry } from '@tanstack/react-start/server-entry';

// NOTE: This is NOT wrapped - auto-instrumentation via the Vite plugin wraps it with `wrapFetchWithSentry`
export default createServerEntry({
  fetch(request, opts) {
    return handler.fetch(request, opts);
  },
});
