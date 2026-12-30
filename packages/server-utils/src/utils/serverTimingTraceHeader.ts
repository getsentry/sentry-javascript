import type { Client } from '@sentry/core';
import { debug, getTraceServerTimingHeader, GLOBAL_OBJ, isSharedCacheable } from '@sentry/core';
import { DEBUG_BUILD } from '../debug-build';

const SERVER_TIMING_HEADER = 'server-timing';

const enabledClients = new WeakSet<Client>();

// Global, because a Void build can have its own copy of the SDK next to the copy that handles the requests.
const voidGlobal = GLOBAL_OBJ as typeof GLOBAL_OBJ & { __SENTRY_VOID_APP__?: { hasPlatformCache: boolean } };

/**
 * Sends the trace of the request in a `Server-Timing` header of the document responses that
 * `wrapServerRequestHandler` returns, so the browser SDK continues it in the pageload span. The
 * counterpart of `addServerTimingTraceHeader` of `@sentry/node` for runtimes with web `Request`
 * handlers. Framework SDKs turn it on; it is off by default.
 */
export function addServerTimingTraceHeader(client: Client): void {
  enabledClients.add(client);
}

/**
 * Turns the header on for a Void app. A Sentry bundler plugin adds the call to the app. It runs when the app loads,
 * and on Cloudflare there is no client yet then.
 *
 * @param hasPlatformCache the cache of the Void platform can be in front of the app
 *
 * @internal Only meant for Sentry-internal SDK usage.
 * @hidden
 */
export function addVoidServerTimingTraceHeader(hasPlatformCache: boolean): void {
  voidGlobal.__SENTRY_VOID_APP__ = { hasPlatformCache };
}

function isEnabled(client: Client, request: Request): boolean {
  if (enabledClients.has(client)) {
    return true;
  }
  const voidApp = voidGlobal.__SENTRY_VOID_APP__;
  if (!voidApp?.hasPlatformCache) {
    return !!voidApp;
  }
  // The platform does not tell the app if it caches a page, but it never caches a request with credentials.
  return ['cookie', 'authorization', 'cf-access-jwt-assertion'].some(name => request.headers.has(name));
}

/**
 * Adds the trace of the current context to the `Server-Timing` header of a document response that
 * no shared cache may store, as `@sentry/node` does. A cache would replay the trace, and the sampling
 * decision, of one visitor to everyone who gets the cached copy. An existing `sentry-trace` entry of
 * the app is left alone.
 *
 * A `fetch` response has immutable headers, so it is copied then.
 */
export function withServerTimingTraceHeader<R extends Response | undefined>(
  client: Client,
  request: Request,
  response: R,
): R {
  if (!response || !isEnabled(client, request)) {
    return response;
  }

  try {
    const headers = response.headers;
    const getHeader = (name: string): string | undefined => headers.get(name) ?? undefined;
    if (!getHeader('content-type')?.toLowerCase().startsWith('text/html') || isSharedCacheable(getHeader)) {
      return response;
    }

    const existingValue = getHeader(SERVER_TIMING_HEADER);
    if (existingValue?.includes('sentry-trace')) {
      return response;
    }

    const traceHeader = getTraceServerTimingHeader();
    if (!traceHeader) {
      return response;
    }

    const value = existingValue ? `${existingValue}, ${traceHeader}` : traceHeader;
    try {
      headers.set(SERVER_TIMING_HEADER, value);
      return response;
    } catch {
      // Passing the original response as the init keeps its status, status text and headers.
      const copy = new Response(response.body, response);
      copy.headers.set(SERVER_TIMING_HEADER, value);
      return copy as R;
    }
  } catch (e) {
    DEBUG_BUILD && debug.warn('Failed to add the trace to the Server-Timing header', e);
    return response;
  }
}
