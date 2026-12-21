import type { GraphQLClientOptions, IntegrationFn } from '@sentry/core';
import {
  defineIntegration,
  extendIntegration,
  graphqlClientIntegration as coreGraphqlClientIntegration,
  stringMatchesSomePattern,
} from '@sentry/core';

const _graphqlClientIntegration = ((options: GraphQLClientOptions) =>
  extendIntegration(coreGraphqlClientIntegration(options), {
    setup(client) {
      client.on('shouldCollectOutgoingRequestBody', (url, decision) => {
        if (stringMatchesSomePattern(url, options.endpoints)) {
          decision.collect = true;
        }
      });
    },
  })) satisfies IntegrationFn;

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
