import { addNonEnumerableProperty, getDefaultIsolationScope, getIsolationScope } from '@sentry/core';
import type { HonoRuntime } from './connInfo';
import { SENTRY_HONO_MIDDLEWARE } from './constants';
import type { Context, MiddlewareHandler } from './honoTypes';
import { captureContextError, passedRequestHandler, requestHandler, responseHandler } from './middlewareHandlers';
import type { SentryHonoMiddlewareOptions } from './types';

// `Symbol.for` (global registry) so the markers are shared even if this module is evaluated from more
// than one copy of `@sentry/server-utils`.
const HONO_REQUEST_HANDLED = Symbol.for('sentry.hono.requestHandled');
// The effective `shouldHandleError` for the request, recorded even by a deduplicated middleware so a
// user-provided callback wins over the default (see below).
const HONO_SHOULD_HANDLE_ERROR = Symbol.for('sentry.hono.shouldHandleError');
// The request and the route of the app that names the request. With them, a deduplicated middleware
// can tell that a wildcard route passed the request to its app.
const HONO_REQUEST_OWNER = Symbol.for('sentry.hono.requestOwner');

type RequestOwner = { request: Request; getRoute: () => string | undefined };

export interface CreateHonoRequestMiddlewareOptions {
  /** Selects where the connection info is read from. */
  runtime: HonoRuntime;

  /** Static `shouldHandleError` callback (Node/Bun/Deno). */
  shouldHandleError?: SentryHonoMiddlewareOptions['shouldHandleError'];

  /**
   * Resolves `shouldHandleError` per request from the context. Cloudflare accepts
   * middleware options as a function of `env`, so the callback is only known once a
   * request comes in. When provided, this wins over the static `shouldHandleError`.
   */
  resolveShouldHandleError?: (context: Context) => SentryHonoMiddlewareOptions['shouldHandleError'];
}

/**
 * The object that carries the per-request dedup/config markers.
 *
 * Prefer the per-request isolation scope over the Hono `Context`, so the request is treated as one
 * even when several Sentry middlewares run for it:
 * - a mounted sub-app that carries its own auto-registered middleware (same context, same scope),
 * - an internal `app.request()` dispatch, which runs in a *new* Hono context but the *same*
 *   isolation scope (so it must not re-record the transaction name or overwrite the request data),
 * - a manual `sentry()` middleware registered alongside the auto-instrumentation.
 *
 * When there is no per-request isolation scope (the default scope), fall back to the context so that
 * at least same-context duplicates are still deduplicated.
 */
function getRequestScope(context: Context): Record<PropertyKey, unknown> {
  const isolationScope = getIsolationScope();
  const target: object = isolationScope === getDefaultIsolationScope() ? context : isolationScope;
  return target as Record<PropertyKey, unknown>;
}

/**
 * Builds the core Sentry request/response Hono middleware: it names the transaction, records the
 * request, and captures unhandled context errors around `next()`.
 *
 * Idempotent per request (see {@link getRequestScope}), so duplicate registrations — a manual
 * `sentry()` alongside the auto-instrumentation, mounted sub-apps, internal `.request()` dispatches —
 * are all safe and run the handling exactly once.
 *
 * A user-provided `shouldHandleError` still takes effect even when the middleware carrying it is
 * deduplicated behind the auto-instrumentation (which is prepended first, per request, from the
 * `Context` constructor hook): the deduplicated middleware records its callback on the request scope, and the
 * middleware that actually runs `responseHandler` uses it in preference to its own default.
 */
export function createHonoRequestMiddleware(options: CreateHonoRequestMiddlewareOptions): MiddlewareHandler {
  const middleware: MiddlewareHandler = async (context, next) => {
    const scope = getRequestScope(context);

    const shouldHandleError = options.resolveShouldHandleError
      ? options.resolveShouldHandleError(context)
      : options.shouldHandleError;
    // Record a user-provided callback so it wins even if this middleware is deduplicated. Runs before
    // the dedup check so a later manual `sentry({ shouldHandleError })` overrides the auto default.
    if (shouldHandleError) {
      addNonEnumerableProperty(scope, HONO_SHOULD_HANDLE_ERROR, shouldHandleError);
    }

    if (scope[HONO_REQUEST_HANDLED]) {
      const owner = scope[HONO_REQUEST_OWNER] as RequestOwner | undefined;
      // `app.all('*', c => innerApp.fetch(c.req.raw))`: the route of the app that owns the name says
      // nothing about the request, so the app that gets the same request names it. That app owns the
      // name while it runs, so only a wildcard route of it passes the name on again.
      const namesRequest = owner && owner.request === context.req.raw && owner.getRoute() === '/*';
      if (namesRequest) {
        addNonEnumerableProperty(scope, HONO_REQUEST_OWNER, {
          request: context.req.raw,
          getRoute: passedRequestHandler(context),
        });
      }

      try {
        await next();
      } finally {
        if (namesRequest) {
          addNonEnumerableProperty(scope, HONO_REQUEST_OWNER, owner);
        }
      }
      // A deduplicated middleware still reports errors from its own context — e.g. an inner
      // `.request()` whose route threw but whose failed response the outer handler swallowed, so the
      // outer context never sees the error. Request data stays owned by the request that ran first, and
      // so does the route name, unless a wildcard route passed the request on (above).
      const dedupShouldHandleError =
        (scope[HONO_SHOULD_HANDLE_ERROR] as SentryHonoMiddlewareOptions['shouldHandleError']) ?? shouldHandleError;
      captureContextError(context, dedupShouldHandleError);
      return;
    }
    addNonEnumerableProperty(scope, HONO_REQUEST_HANDLED, true);

    try {
      const getRoute = requestHandler(context, options.runtime);
      addNonEnumerableProperty(scope, HONO_REQUEST_OWNER, { request: context.req.raw, getRoute });

      await next(); // Handler runs in between Request above ⤴ and Response below ⤵

      const effectiveShouldHandleError =
        (scope[HONO_SHOULD_HANDLE_ERROR] as SentryHonoMiddlewareOptions['shouldHandleError']) ?? shouldHandleError;
      responseHandler(context, effectiveShouldHandleError);
    } finally {
      // An isolation scope that outlives the request (e.g. forked once around the whole server on a
      // runtime without per-request isolation) must not dedupe the next request against this one.
      addNonEnumerableProperty(scope, HONO_REQUEST_HANDLED, undefined);
      addNonEnumerableProperty(scope, HONO_SHOULD_HANDLE_ERROR, undefined);
      addNonEnumerableProperty(scope, HONO_REQUEST_OWNER, undefined);
    }
  };

  addNonEnumerableProperty(middleware, SENTRY_HONO_MIDDLEWARE, true);
  return middleware;
}
