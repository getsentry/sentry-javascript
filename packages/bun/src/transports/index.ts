import * as zlib from 'node:zlib';
import type { BaseTransportOptions, Transport, TransportMakeRequestResponse, TransportRequest } from '@sentry/core';
import { createTransport, suppressTracing } from '@sentry/core';

export interface BunTransportOptions extends BaseTransportOptions {
  /**
   * Compresses envelopes larger than 1KB. Set `false` to send them uncompressed.
   *
   * Defaults to `'zstd'`, or to `false` when the `tunnel` option is set, because a tunnel has to accept the encoding.
   */
  compression?: 'zstd' | 'gzip' | false;
}

const COMPRESSION_THRESHOLD = 1024;

// `@sentry/elysia` also loads this transport on Node.js, which has zstd from 22.15 and 23.8 on.
const zstdCompress = (zlib as { zstdCompress?: typeof zlib.gzip }).zstdCompress;

/**
 * Creates a Transport that uses the Fetch API to send events to Sentry.
 */
export function makeFetchTransport(options: BunTransportOptions): Transport {
  const compression = options.compression ?? (!options.tunnel && 'zstd');
  const encoding = compression === 'zstd' && !zstdCompress ? 'gzip' : compression;

  function makeRequest(request: TransportRequest): PromiseLike<TransportMakeRequestResponse> {
    const compress = encoding && request.body.length > COMPRESSION_THRESHOLD;

    return (compress ? compressBody(request.body, encoding) : Promise.resolve(request.body)).then(body => {
      const requestOptions: RequestInit = {
        body: body as BodyInit,
        method: 'POST',
        headers: compress ? { ...options.headers, 'Content-Encoding': encoding } : options.headers,
      };

      return suppressTracing(() => {
        return fetch(options.url, requestOptions).then(response => {
          return {
            statusCode: response.status,
            headers: {
              'x-sentry-rate-limits': response.headers.get('X-Sentry-Rate-Limits'),
              'retry-after': response.headers.get('Retry-After'),
            },
          };
        });
      });
    });
  }

  return createTransport(options, makeRequest);
}

function compressBody(body: string | Uint8Array, encoding: 'zstd' | 'gzip'): Promise<Uint8Array> {
  const compress = encoding === 'zstd' && zstdCompress ? zstdCompress : zlib.gzip;

  return new Promise((resolve, reject) => {
    compress(body, (error, result) => (error ? reject(error) : resolve(result)));
  });
}
