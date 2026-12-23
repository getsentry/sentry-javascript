import type { Transport, TransportMakeRequestResponse, TransportRequest } from '@sentry/core';
import { createTransport, makePromiseBuffer } from '@sentry/core';
import { clearCachedImplementation, getNativeImplementation } from '@sentry/browser-utils';
import { WINDOW } from '../helpers';
import type { BrowserTransportOptions } from './types';

const DEFAULT_BROWSER_TRANSPORT_BUFFER_SIZE = 40;

/**
 * Creates a Transport that uses the Fetch API to send events to Sentry.
 */
export function makeFetchTransport(
  options: BrowserTransportOptions,
  nativeFetch: typeof WINDOW.fetch = getNativeImplementation('fetch'),
): Transport {
  let pendingBodySize = 0;
  let pendingCount = 0;
  // `Content-Encoding` makes the request need a CORS preflight, which Chrome 80 doesn't send for `keepalive` requests.
  // `Intl.DisplayNames` shipped in Chrome 81, and in Firefox and Safari before `CompressionStream`.
  let canCompress =
    options.compression === 'gzip' && typeof CompressionStream !== 'undefined' && 'DisplayNames' in Intl;
  // `pagehide` fires while the page is still visible, and the page is gone before a running compression ends. Until
  // `pageshow`, plain bodies go out, including those of compressions that are still running.
  let isLeaving = false;
  const leaveListeners = new Set<(compressed: undefined) => void>();
  if (canCompress) {
    WINDOW.addEventListener?.(
      'pagehide',
      () => {
        isLeaving = true;
        leaveListeners.forEach(resolve => resolve(undefined));
      },
      true,
    );
    WINDOW.addEventListener?.('pageshow', () => (isLeaving = false), true);
  }

  function gzipUntilPagehide(body: string): Promise<Uint8Array | undefined> {
    let resolveLeft: (compressed: undefined) => void = () => undefined;
    const left = new Promise<undefined>(resolve => {
      resolveLeft = resolve;
      leaveListeners.add(resolve);
    });
    return Promise.race([gzip(body), left]).then(compressed => {
      leaveListeners.delete(resolveLeft);
      return compressed;
    });
  }

  async function makeRequest(request: TransportRequest): Promise<TransportMakeRequestResponse> {
    // Binary bodies are mostly replay recordings, which are compressed already. A hidden page may be unloading.
    const compressedBody =
      canCompress && !isLeaving && typeof request.body === 'string' && WINDOW.document?.visibilityState !== 'hidden'
        ? await gzipUntilPagehide(request.body)
        : undefined;
    const body = compressedBody || request.body;
    const requestSize = body.length;
    pendingBodySize += requestSize;
    pendingCount++;

    const requestOptions: RequestInit = {
      body: body as BodyInit,
      method: 'POST',
      referrerPolicy: 'strict-origin',
      headers: options.headers,
      // Outgoing requests are usually cancelled when navigating to a different page, causing a "TypeError: Failed to
      // fetch" error and sending a "network_error" client-outcome - in Chrome, the request status shows "(cancelled)".
      // The `keepalive` flag keeps outgoing requests alive, even when switching pages. We want this since we're
      // frequently sending events right before the user is switching pages (eg. when finishing navigation transactions).
      // Gotchas:
      // - `keepalive` isn't supported by Firefox
      // - As per spec (https://fetch.spec.whatwg.org/#http-network-or-cache-fetch):
      //   If the sum of contentLength and inflightKeepaliveBytes is greater than 64 kibibytes, then return a network error.
      //   We will therefore only activate the flag when we're below that limit.
      // There is also a limit of requests that can be open at the same time, so we also limit this to 15
      // See https://github.com/getsentry/sentry-javascript/pull/7553 for details
      keepalive: pendingBodySize <= 60_000 && pendingCount < 15,
      ...options.fetchOptions,
    };

    if (compressedBody) {
      const headers = new Headers(requestOptions.headers);
      headers.set('Content-Encoding', 'gzip');
      requestOptions.headers = headers;
    }

    try {
      // Note: We do not need to suppress tracing here, because we are using the native fetch, instead of our wrapped one.
      const response = await nativeFetch(options.url, requestOptions);

      // A tunnel that can't read gzip answers 415, like Next.js edge middleware outside Vercel, or 400, like older
      // SDK versions or an API gateway that mangles binary bodies. It gets the plain envelope instead.
      if (compressedBody && options.tunnel && (response.status === 415 || response.status === 400)) {
        canCompress = false;
        return await makeRequest(request);
      }

      return {
        statusCode: response.status,
        headers: {
          'x-sentry-rate-limits': response.headers.get('X-Sentry-Rate-Limits'),
          'retry-after': response.headers.get('Retry-After'),
        },
      };
    } catch (e) {
      clearCachedImplementation('fetch');
      throw e;
    } finally {
      pendingBodySize -= requestSize;
      pendingCount--;
    }
  }

  return createTransport(
    options,
    makeRequest,
    makePromiseBuffer(options.bufferSize || DEFAULT_BROWSER_TRANSPORT_BUFFER_SIZE),
  );
}

async function gzip(body: string): Promise<Uint8Array | undefined> {
  // Workers, extensions and `fetch` polyfills can have a `CompressionStream` or `Response` that throws or has no body.
  try {
    const stream = (new Response(body).body as ReadableStream).pipeThrough(new CompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return undefined;
  }
}
