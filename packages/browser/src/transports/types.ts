import type { BaseTransportOptions } from '@sentry/core';

export interface BrowserTransportOptions extends BaseTransportOptions {
  /** Fetch API init parameters. Used by the FetchTransport */
  fetchOptions?: RequestInit;
  /**
   * Compresses envelope bodies with `CompressionStream` in browsers that support it, and sends them with
   * `Content-Encoding: gzip`. Browsers without `CompressionStream` send them uncompressed.
   *
   * Defaults to `'gzip'`, or to `false` when the `tunnel` option is set, because a tunnel has to accept
   * gzipped envelopes. Set `'gzip'` to compress envelopes sent through a tunnel that does.
   */
  compression?: 'gzip' | false;
}
