import { getClient } from '@sentry/core';
import { SENTRY_MIDDLEWARE_SPAN } from './constants';
import { type MiddlewareHandler } from './honoTypes';
import { wrapMiddlewareWithSpan } from './wrapMiddlewareSpan';

/**
 * Gives a span to a middleware that Hono does not see, because the framework calls it from the route handler
 * (the directory middleware of Void). A Sentry bundler plugin adds the call to the module of the framework.
 *
 * @internal Only meant for Sentry-internal SDK usage.
 * @hidden
 */
export function wrapMiddlewareWithNamedSpan<T>(handler: T, spanName: string): T {
  if (typeof handler !== 'function') return handler;

  const middleware = handler as unknown as MiddlewareHandler;
  // Two files can export the same function, so the name of the span goes on a function of this call.
  const named: MiddlewareHandler = (context, next) => middleware(context, next);
  Object.defineProperty(named, SENTRY_MIDDLEWARE_SPAN, { value: spanName });
  const withSpan = wrapMiddlewareWithSpan(named);

  const wrapped: MiddlewareHandler = (context, next) =>
    (getClient()?.getIntegrationByName('Hono') ? withSpan : middleware)(context, next);
  return wrapped as unknown as T;
}
