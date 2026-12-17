import { SENTRY_OP, SENTRY_ORIGIN } from '@sentry/conventions/attributes';
import { MIDDLEWARE } from '@sentry/conventions/op';
import {
  getActiveSpan,
  getOriginalFunction,
  getRootSpan,
  SPAN_STATUS_ERROR,
  startInactiveSpan,
  type WrappedFunction,
} from '@sentry/core';
import { type MiddlewareHandler } from './honoTypes';
import { SENTRY_HONO_MIDDLEWARE, SENTRY_MIDDLEWARE_SPAN } from './constants';
import { defaultShouldHandleError } from './defaultShouldHandleError';
import { sentryOriginalTraps } from './sentryOriginalTraps';

const MIDDLEWARE_ORIGIN = 'auto.middleware.hono';

/**
 * Wraps a Hono middleware handler so that its execution is traced as a Sentry span.
 * Explicitly parents each span under the root (transaction) span so that all middleware
 * spans are siblings — even when OTel instrumentation introduces nested active contexts
 * (onion order: A → B → handler → B → A would otherwise nest B under A).
 */
export function wrapMiddlewareWithSpan(handler: MiddlewareHandler): MiddlewareHandler {
  const marks = handler as unknown as Record<PropertyKey, unknown>;
  // Never turn Sentry's own request/response middleware into a middleware span — e.g. when an
  // auto-instrumented sub-app carrying it is mounted into a parent and its handlers get wrapped.
  if (marks[SENTRY_HONO_MIDDLEWARE] || marks[SENTRY_MIDDLEWARE_SPAN] === false) {
    return handler;
  }

  if (getOriginalFunction(handler as unknown as WrappedFunction)) {
    return handler;
  }

  return new Proxy(handler, {
    async apply(_target, _thisArg, args: Parameters<MiddlewareHandler>) {
      const [context, next] = args;
      const activeSpan = getActiveSpan();
      const rootSpan = activeSpan ? getRootSpan(activeSpan) : undefined;
      const spanName = marks[SENTRY_MIDDLEWARE_SPAN];
      const span = startInactiveSpan({
        name: typeof spanName === 'string' ? spanName : handler.name || '<anonymous>',
        onlyIfParent: true,
        parentSpan: rootSpan,
        attributes: {
          [SENTRY_OP]: MIDDLEWARE,
          [SENTRY_ORIGIN]: MIDDLEWARE_ORIGIN,
        },
      });

      try {
        return await handler(context, next);
      } catch (error) {
        // Error capture is handled by `responseHandler` via `context.error`, so this wrapper only sets
        // span status (based on our default "error" conditions) and rethrows (no `captureException`).
        if (defaultShouldHandleError(error)) {
          span.setStatus({ code: SPAN_STATUS_ERROR, message: 'internal_error' });
        }
        throw error;
      } finally {
        span.end();
      }
    },
    ...sentryOriginalTraps(handler),
  });
}
