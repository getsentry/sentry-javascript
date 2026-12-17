import * as zlib from 'node:zlib';
import type { BaseTransportOptions, Transport, TransportMakeRequestResponse, TransportRequest } from '@sentry/core';
import { consoleSandbox, createTransport, debug, suppressTracing } from '@sentry/core';

export interface DenoTransportOptions extends BaseTransportOptions {
  /**
   * Compresses envelopes larger than 1KB. Set `false` to send them uncompressed.
   *
   * Defaults to `'zstd'`, or to `'gzip'` on Deno versions without zstd support. Defaults to `false` when the `tunnel`
   * option is set, because a tunnel has to accept the encoding.
   */
  compression?: 'zstd' | 'gzip' | false;
}

const COMPRESSION_THRESHOLD = 1024;

// Deno has zstd in `node:zlib` from 2.6.9 on.
const zstdCompress = (zlib as { zstdCompress?: typeof zlib.gzip }).zstdCompress;

/**
 * Creates a Transport that uses the Fetch API to send events to Sentry.
 */
export function makeFetchTransport(options: DenoTransportOptions): Transport {
  const url = new URL(options.url);
  const compression = options.compression ?? (!options.tunnel && 'zstd');
  const encoding = compression === 'zstd' && !zstdCompress ? 'gzip' : compression;

  Deno.permissions
    .query({ name: 'net', host: url.host })
    .then(({ state }) => {
      if (state !== 'granted') {
        consoleSandbox(() => {
          console.warn(`Sentry SDK requires 'net' permission to send events.
    Run with '--allow-net=${url.host}' to grant the required permissions.`);
        });
      }
    })
    .catch(() => {
      debug.warn('Failed to read the "net" permission.');
    });

  function makeRequest(request: TransportRequest): PromiseLike<TransportMakeRequestResponse> {
    const compress = encoding && request.body.length > COMPRESSION_THRESHOLD;

    return (compress ? compressBody(request.body, encoding) : Promise.resolve(request.body)).then(body => {
      const requestOptions: RequestInit = {
        body: body as BodyInit,
        method: 'POST',
        referrerPolicy: 'strict-origin',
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
