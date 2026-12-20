import {
  CODE_FUNCTION_NAME,
  HTTP_REQUEST_METHOD,
  HTTP_ROUTE,
  SENTRY_OP,
  URL_FULL,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { FUNCTION, HANDLER } from '@sentry/conventions/op';
import type { Span, SpanAttributes } from '@sentry/core';
import {
  getActiveSpan,
  getClient,
  getDefaultIsolationScope,
  getIsolationScope,
  getRootSpan,
  hasSpanStreamingEnabled,
  REQUEST_HANDLER_SPAN_NAME_FALLBACK,
  spanToJSON,
  startSpan,
  filterCollectedUrl,
} from '@sentry/core';
import { setHttpServerSpanRouteAttribute } from '@sentry/server-utils';
import type { AnyFn } from './helpers';
import { copyDecoratorState, HTTP_ORIGIN, isWrapped, markWrapped } from './helpers';
import { AttributeNames, NestType } from './enums';

/**
 * Shared span-emitting logic for the NestJS route/controller spans
 * (app-creation / request-context / request-handler). Used by the orchestrion
 * channel subscriber.
 */

const NESTJS_COMPONENT = '@nestjs/core';

/** Minimal request shape, across the express/fastify/node adapters. */
interface NestRequest {
  route?: { path?: string };
  routeOptions?: { url?: string };
  routerPath?: string;
  method?: string;
  baseUrl?: string;
  originalUrl?: string;
  url?: string;
}

/** Span options for the `Create Nest App` (app_creation, `function` op) span. */
export function getAppCreationSpanOptions(
  moduleVersion?: string,
  moduleName?: string,
): { name: string; attributes: SpanAttributes } {
  return {
    name: 'Create Nest App',
    attributes: {
      component: NESTJS_COMPONENT,
      [SENTRY_OP]: FUNCTION,
      [SENTRY_ORIGIN]: HTTP_ORIGIN,
      [AttributeNames.TYPE]: NestType.APP_CREATION,
      [AttributeNames.VERSION]: moduleVersion || undefined,
      [AttributeNames.MODULE]: moduleName || undefined,
    },
  };
}

/**
 * Wrap the route-handler callback so each invocation opens the request-handler
 * (`handler` op) span. Preserve the original `.name`, reflect-metadata, and own
 * properties so NestJS reflection and other decorators are unaffected.
 */
export function wrapRouteHandler(callback: AnyFn, moduleVersion?: string): AnyFn {
  if (isWrapped(callback)) {
    return callback;
  }
  const spanName = callback.name || 'anonymous nest handler';
  const attributes: SpanAttributes = {
    component: NESTJS_COMPONENT,
    [SENTRY_OP]: HANDLER,
    [SENTRY_ORIGIN]: HTTP_ORIGIN,
    [AttributeNames.TYPE]: NestType.REQUEST_HANDLER,
    [AttributeNames.CALLBACK]: callback.name,
    [AttributeNames.VERSION]: moduleVersion || undefined,
  };
  const wrapped = function (this: unknown, ...args: unknown[]): unknown {
    const client = getClient();
    // With span streaming, span names have to be low cardinality. This wrapper
    // sees only the controller method, not the request, so it has no route to
    // name the span after and takes the static fallback. The enclosing
    // request-context span carries `http.route`, and the callback name stays on
    // the `nestjs.callback` attribute.
    const isStreamedSpan = !!client && hasSpanStreamingEnabled(client);

    return startSpan({ name: isStreamedSpan ? REQUEST_HANDLER_SPAN_NAME_FALLBACK : spanName, attributes }, () =>
      callback.apply(this, args),
    );
  };
  if (callback.name) {
    Object.defineProperty(wrapped, 'name', { value: callback.name });
  }
  copyDecoratorState(callback, wrapped);
  markWrapped(wrapped);
  return wrapped;
}

/** `http.server` spans whose route comes from Nest and not from a framework integration. */
const spansWithNestRoute = new WeakSet<Span>();

/**
 * `@nestjs/platform-node` has no framework integration that puts the route on the `http.server` span.
 *
 * Keep a route that a framework integration set, because it can differ from the one of Nest, e.g. for
 * catch-all routes. A route that Nest set is replaced, because a handler can pass the request on to the
 * next matching route with `next()`.
 */
function setRouteOnHttpServerSpan(route: string): void {
  const activeSpan = getActiveSpan();
  const rootSpan = activeSpan && getRootSpan(activeSpan);
  if (rootSpan && (spansWithNestRoute.has(rootSpan) || !spanToJSON(rootSpan).attributes[HTTP_ROUTE])) {
    spansWithNestRoute.add(rootSpan);
    setHttpServerSpanRouteAttribute(route);
  }
}

/**
 * `SentryTracingInterceptor` sets the same name, but it runs after the guards, so errors thrown in a
 * guard would keep the raw URL.
 */
function setTransactionNameOnIsolationScope(method: string | undefined, route: string): void {
  const isolationScope = getIsolationScope();
  if (isolationScope !== getDefaultIsolationScope()) {
    isolationScope.setTransactionName(`${(method || 'GET').toUpperCase()} ${route}`);
  }
}

/**
 * Wrap the per-request handler that `RouterExecutionContext.create` returns so
 * each request opens the request-context (`function` op) span (REQUEST_CONTEXT),
 * carrying controller/callback names plus the per-request http.* attributes.
 */
export function wrapRequestContextHandler(
  handler: AnyFn,
  instanceName: string,
  callbackName: string,
  moduleVersion?: string,
): AnyFn {
  const spanName = callbackName ? `${instanceName}.${callbackName}` : instanceName;
  const wrapped = function (this: unknown, ...handlerArgs: unknown[]): unknown {
    const req = (handlerArgs[0] || {}) as NestRequest;
    const httpRoute = req.route?.path || req.routeOptions?.url || req.routerPath;
    // With a `baseUrl`, the Nest app is mounted on another app and only knows its own part of the route.
    if (httpRoute && !req.baseUrl) {
      setRouteOnHttpServerSpan(httpRoute);
      // Fastify requests have no `route`. The Fastify integration sets the name before any user code runs,
      // so setting it again could only overwrite a custom name.
      if (req.route) {
        setTransactionNameOnIsolationScope(req.method, httpRoute);
      }
    }
    const attributes: SpanAttributes = {
      component: NESTJS_COMPONENT,
      [SENTRY_ORIGIN]: HTTP_ORIGIN,
      [SENTRY_OP]: FUNCTION,
      [CODE_FUNCTION_NAME]: spanName,
      [AttributeNames.TYPE]: NestType.REQUEST_CONTEXT,
      [AttributeNames.CONTROLLER]: instanceName,
      [AttributeNames.CALLBACK]: callbackName,
      [AttributeNames.VERSION]: moduleVersion || undefined,
      [HTTP_ROUTE]: httpRoute || undefined,
      // oxlint-disable-next-line typescript/no-deprecated
      [HTTP_REQUEST_METHOD]: req.method || undefined,
      [URL_FULL]: filterCollectedUrl(req.originalUrl || req.url || undefined),
    };
    return startSpan({ name: spanName, attributes }, () => handler.apply(this, handlerArgs));
  };
  markWrapped(wrapped);
  return wrapped;
}
