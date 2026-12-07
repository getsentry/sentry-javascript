import type { IntegrationFn } from '@sentry/core';
import { defineIntegration } from '@sentry/core';
import type { FastifyIntegration, FastifyLayerType, FastifyReply, FastifyRequest } from './types';
import { instrumentFastify } from './instrumentation';
import { defaultShouldHandleError, INTEGRATION_NAME } from './utils';
import { subscribeToFastifyErrorChannel } from './errors';

/**
 * Options for the Fastify integration.
 *
 * `shouldHandleError` - Callback method deciding whether error should be captured and sent to Sentry
 *
 * `ignoreLayersType` - Types of Fastify hooks and handlers that get no span
 *
 * @example
 *
 * ```javascript
 * Sentry.init({
 *   integrations: [
 *     Sentry.fastifyIntegration({
 *       shouldHandleError(_error, _request, reply) {
 *         return reply.statusCode >= 500;
 *       },
 *     });
 *   },
 * });
 * ```
 *
 */
interface FastifyIntegrationOptions {
  /**
   * Callback method deciding whether error should be captured and sent to Sentry
   * @param error Captured Fastify error
   * @param request Fastify request (or any object containing at least method, routeOptions.url, and routerPath)
   * @param reply Fastify reply (or any object containing at least statusCode)
   */
  shouldHandleError: (error: Error, request: FastifyRequest, reply: FastifyReply) => boolean;

  /**
   * Do not create spans for hooks and handlers of the given types. This is the same option as in
   * the Express and Koa integrations. A type is the value of the `fastify.type` attribute on the span:
   *
   * - `'hook'`: hooks added with `addHook`, and the not-found handler with its hooks
   * - `'route-hook'`: hooks set on a route
   * - `'request-handler'`: route handlers
   *
   * The integration does not wrap ignored hooks and handlers, so they cause no work on a request.
   * That makes this option cheaper than `ignoreSpans`.
   *
   * @example
   * ```javascript
   * Sentry.fastifyIntegration({ ignoreLayersType: ['hook', 'route-hook'] });
   * ```
   */
  ignoreLayersType: FastifyLayerType[];
}

const _fastifyIntegration = (({
  shouldHandleError,
  ignoreLayersType = [],
}: Partial<FastifyIntegrationOptions> = {}) => {
  let _shouldHandleError: (error: Error, request: FastifyRequest, reply: FastifyReply) => boolean;

  return {
    name: INTEGRATION_NAME,
    setupOnce() {
      _shouldHandleError = shouldHandleError || defaultShouldHandleError;

      subscribeToFastifyErrorChannel();
      instrumentFastify();
    },
    getShouldHandleError() {
      return _shouldHandleError;
    },
    getIgnoreLayersType() {
      return ignoreLayersType;
    },
  } satisfies FastifyIntegration;
}) satisfies IntegrationFn;

/**
 * Adds Sentry tracing instrumentation for [Fastify](https://fastify.dev/).
 * This integration supports Fastify v3.21.0-v6.
 *
 * For more information, see the [fastify documentation](https://docs.sentry.io/platforms/javascript/guides/fastify/).
 *
 * @example
 * ```javascript
 * const Sentry = require('@sentry/node');
 *
 * Sentry.init({
 *   integrations: [Sentry.fastifyIntegration()],
 * })
 * ```
 */
export const fastifyIntegration = defineIntegration(_fastifyIntegration);

/**
 * No-op kept so existing `setupFastifyErrorHandler(app)` calls keep working.
 * `fastifyIntegration` captures errors on its own.
 *
 * @deprecated Remove this call. To filter errors, set `shouldHandleError` on `fastifyIntegration` instead.
 */
export function setupFastifyErrorHandler(_fastify: unknown): void {
  // noop
}
