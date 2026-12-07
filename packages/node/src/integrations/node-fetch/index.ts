import type { IntegrationFn, DefinedIntegration } from '@sentry/core';
import { getClient, hasSpansEnabled } from '@sentry/core';
import type { NodeClientOptions } from '../../types';
import type { NodeFetchOptions } from './types';
import { instrumentUndici } from './undici-instrumentation';

const _nativeNodeFetchIntegration = ((options: NodeFetchOptions = {}) => {
  return {
    name: 'NodeFetch' as const,
    _options: options,
    setupOnce() {
      const clientOptions = getClient()?.getOptions();
      instrumentUndici({
        ...options,
        spans: _shouldInstrumentSpans(options, clientOptions),
      });
    },
  };
}) satisfies IntegrationFn;

/**
 * Instrument outgoing fetch requests made through the native node `fetch` API.
 * This emits (depending on the integration options) spans and breadcrumbs, as well as injecting trace propagation headers into the request.
 */
export const nativeNodeFetchIntegration: DefinedIntegration<typeof _nativeNodeFetchIntegration> =
  _nativeNodeFetchIntegration;

function _shouldInstrumentSpans(options: NodeFetchOptions, clientOptions: Partial<NodeClientOptions> = {}): boolean {
  // If `spans` is passed in, it takes precedence. Otherwise emit spans whenever tracing is enabled;
  // fetch instrumentation is channel-based and does not depend on a Sentry OpenTelemetry tracer provider.
  return options.spans ?? hasSpansEnabled(clientOptions);
}
