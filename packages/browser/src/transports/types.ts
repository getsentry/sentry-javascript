import type { BaseTransportOptions } from '@sentry/core';

export interface BrowserTransportOptions extends BaseTransportOptions {
  /** Fetch API init parameters. Used by the FetchTransport */
  fetchOptions?: RequestInit;
  /**
   * Set to `'gzip'` to compress envelopes with `CompressionStream` and send them with `Content-Encoding: gzip`, which
   * cuts their size about fivefold. Browsers without `CompressionStream` send them uncompressed.
   *
   * The header makes cross-origin requests send a CORS preflight, so the DSN host must allow `Content-Encoding`. Sentry
   * and self-hosted Relay do, but a proxy in front of them may not. With `tunnel`, the tunnel must accept gzipped
   * envelopes, which the SDK's own tunnel handlers do.
   *
   * Defaults to `false`.
   */
  compression?: 'gzip' | false;
}
