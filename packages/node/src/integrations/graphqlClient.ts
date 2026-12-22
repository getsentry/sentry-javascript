import type { Client, GraphQLClientOptions, IntegrationFn, Span } from '@sentry/core';
import {
  defineIntegration,
  extendIntegration,
  graphqlClientIntegration as coreGraphqlClientIntegration,
  MAX_BODY_BYTE_LENGTH,
  stringMatchesSomePattern,
} from '@sentry/core';
import { subscribeDiagnosticsChannel } from '@sentry/server-utils';
import { getAbsoluteUrl } from '../utils/outgoingFetchRequest';
import type { RequestBodyChunkSentMessage, RequestMessage, UndiciRequest } from './node-fetch/types';

interface PendingRequest {
  span: Span;
  url: string;
  startTimestamp: number;
  chunks: Uint8Array[];
  size: number;
}

const _graphqlClientIntegration = ((options: GraphQLClientOptions) =>
  extendIntegration(coreGraphqlClientIntegration(options), {
    setup(client: Client) {
      collectFetchRequestBodies(client, options.endpoints);
    },
  })) satisfies IntegrationFn;

/**
 * undici gets the body as a stream that we can't read without consuming it, so we collect the chunks
 * while they are sent and then emit `beforeOutgoingRequestSpan` again, this time with the body.
 */
function collectFetchRequestBodies(client: Client, endpoints: GraphQLClientOptions['endpoints']): void {
  const pendingRequests = new WeakMap<UndiciRequest, PendingRequest>();

  client.on('beforeOutgoingRequestSpan', (span, { input, startTimestamp }) => {
    const request = Array.isArray(input) ? (input[0] as UndiciRequest | string) : undefined;
    if (!request || typeof request === 'string') {
      return;
    }

    const url = getAbsoluteUrl(request.origin, request.path);
    if (stringMatchesSomePattern(url, endpoints)) {
      pendingRequests.set(request, { span, url, startTimestamp, chunks: [], size: 0 });
    }
  });

  // Only published by undici >= 7.11 (Node.js >= 24.4)
  subscribeDiagnosticsChannel('undici:request:bodyChunkSent', message => {
    const { request, chunk } = message as RequestBodyChunkSentMessage;
    const pending = pendingRequests.get(request);
    if (!pending) {
      return;
    }

    const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    pending.size += bytes.byteLength;
    if (pending.size > MAX_BODY_BYTE_LENGTH) {
      pendingRequests.delete(request);
      return;
    }
    pending.chunks.push(bytes);
  });

  subscribeDiagnosticsChannel('undici:request:bodySent', message => {
    const { request } = message as RequestMessage;
    const pending = pendingRequests.get(request);
    pendingRequests.delete(request);

    if (pending?.chunks.length) {
      const { span, url, startTimestamp, chunks } = pending;
      client.emit('beforeOutgoingRequestSpan', span, {
        input: [url, { method: request.method, body: Buffer.concat(chunks).toString('utf8') }],
        startTimestamp,
      });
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
