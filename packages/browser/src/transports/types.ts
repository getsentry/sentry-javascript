import type { BaseTransportOptions } from '@sentry/core';

export interface BrowserTransportOptions extends BaseTransportOptions {
  /** Fetch API init parameters. Used by the FetchTransport */
  fetchOptions?: RequestInit;
  /**
   * Compresses envelope bodies with `CompressionStream` in browsers that support it, and sends them with
   * `Content-Encoding: gzip`. Browsers without `CompressionStream` send them uncompressed.
   *
   * Defaults to `'gzip'`, or to `false` when `tunnel` is set, because the tunnel has to accept gzipped envelopes. Set
   * `'gzip'` for a tunnel that does.
   */
  compression?: 'gzip' | false;
}
