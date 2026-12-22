import type { Client, GraphQLClientOptions, IntegrationFn } from '@sentry/core';
import {
  _INTERNAL_addGraphQLDataToSpan,
  defineIntegration,
  extendIntegration,
  getClient,
  graphqlClientIntegration as coreGraphqlClientIntegration,
  MAX_BODY_BYTE_LENGTH,
  stringMatchesSomePattern,
} from '@sentry/core';
import { subscribeDiagnosticsChannel } from '@sentry/server-utils';
import { getAbsoluteUrl } from '../utils/outgoingFetchRequest';
import type { RequestBodyChunkSentMessage, RequestMessage, UndiciRequest } from './node-fetch/types';
import { getUndiciRequestSpan } from './node-fetch/undici-instrumentation';

// The core integration stays for `@sentry/bun`, whose fetch instrumentation has the body up front.
const _graphqlClientIntegration = ((options: GraphQLClientOptions) =>
  extendIntegration(coreGraphqlClientIntegration(options), {
    setup(client: Client) {
      instrumentUndiciGraphQLRequests(client, options);
    },
  })) satisfies IntegrationFn;

/**
 * undici gets the body as a stream that we can't read without consuming it, so we collect the chunks
 * while they are sent.
 */
function instrumentUndiciGraphQLRequests(client: Client, options: GraphQLClientOptions): void {
  const requestBodies = new WeakMap<UndiciRequest, { chunks: Uint8Array[]; size: number }>();

  subscribeDiagnosticsChannel('undici:request:create', message => {
    const { request } = message as RequestMessage;
    if (
      getClient() === client &&
      stringMatchesSomePattern(getAbsoluteUrl(request.origin, request.path), options.endpoints)
    ) {
      requestBodies.set(request, { chunks: [], size: 0 });
    }
  });

  // Only published by undici >= 7.11 (Node.js >= 24.4)
  subscribeDiagnosticsChannel('undici:request:bodyChunkSent', message => {
    const { request, chunk } = message as RequestBodyChunkSentMessage;
    const body = requestBodies.get(request);
    if (!body || !getUndiciRequestSpan(request)?.isRecording()) {
      return;
    }

    const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    body.size += bytes.byteLength;
    if (body.size > MAX_BODY_BYTE_LENGTH) {
      requestBodies.delete(request);
      return;
    }
    body.chunks.push(bytes);
  });

  subscribeDiagnosticsChannel('undici:request:bodySent', message => {
    const { request } = message as RequestMessage;
    const body = requestBodies.get(request);
    const span = getUndiciRequestSpan(request);
    requestBodies.delete(request);

    if (span && body?.chunks.length) {
      _INTERNAL_addGraphQLDataToSpan(client, options, span, Buffer.concat(body.chunks).toString('utf8'));
    }
  });
}

/**
 * Adds the GraphQL operation name, type and document to the spans of outgoing `fetch` requests to
 * the configured GraphQL endpoints.
 *
 * @example
 * ```javascript
 * Sentry.init({
 *   integrations: [Sentry.graphqlClientIntegration({ endpoints: ['https://api.example.com/graphql'] })],
 * });
 * ```
 */
export const graphqlClientIntegration = /* @__PURE__ */ defineIntegration(_graphqlClientIntegration);
