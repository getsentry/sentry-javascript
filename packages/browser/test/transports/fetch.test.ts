import { gunzipSync } from 'node:zlib';
import type { EventEnvelope, EventItem, ReplayEnvelope } from '@sentry/core';
import { createEnvelope, serializeEnvelope } from '@sentry/core';
import type { Mock } from 'vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeFetchTransport } from '../../src/transports/fetch';
import type { BrowserTransportOptions } from '../../src/transports/types';

const DEFAULT_FETCH_TRANSPORT_OPTIONS: BrowserTransportOptions = {
  url: 'https://sentry.io/api/42/store/?sentry_key=123&sentry_version=7',
  recordDroppedEvent: () => undefined,
};

const ERROR_ENVELOPE = createEnvelope<EventEnvelope>({ event_id: 'aa3ff046696b4bc6b609ce6d28fde9e2', sent_at: '123' }, [
  [{ type: 'event' }, { event_id: 'aa3ff046696b4bc6b609ce6d28fde9e2' }] as EventItem,
]);

const LARGE_ERROR_ENVELOPE = createEnvelope<EventEnvelope>(
  { event_id: 'aa3ff046696b4bc6b609ce6d28fde9e2', sent_at: '123' },
  [[{ type: 'event' }, { event_id: 'aa3ff046696b4bc6b609ce6d28fde9e2', message: 'x'.repeat(10 * 900) }] as EventItem],
);

class Headers {
  headers: { [key: string]: string } = {};
  get(key: string) {
    return this.headers[key] || null;
  }
  set(key: string, value: string) {
    this.headers[key] = value;
  }
}

describe('fetchTransport', () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  it('calls fetch with the given URL', async () => {
    const mockFetch = vi.fn(() =>
      Promise.resolve({
        headers: new Headers(),
        status: 200,
        text: () => Promise.resolve({}),
      }),
    ) as unknown as typeof window.fetch;
    const transport = makeFetchTransport({ ...DEFAULT_FETCH_TRANSPORT_OPTIONS, compression: false }, mockFetch);

    expect(mockFetch).toHaveBeenCalledTimes(0);
    await transport.send(ERROR_ENVELOPE);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    expect(mockFetch).toHaveBeenLastCalledWith(DEFAULT_FETCH_TRANSPORT_OPTIONS.url, {
      body: serializeEnvelope(ERROR_ENVELOPE),
      method: 'POST',
      keepalive: true,
      referrerPolicy: 'strict-origin',
    });
  });

  it('sets rate limit headers', async () => {
    const headers = {
      get: vi.fn(),
    };

    const mockFetch = vi.fn(() =>
      Promise.resolve({
        headers,
        status: 200,
        text: () => Promise.resolve({}),
      }),
    ) as unknown as typeof window.fetch;
    const transport = makeFetchTransport(DEFAULT_FETCH_TRANSPORT_OPTIONS, mockFetch);

    expect(headers.get).toHaveBeenCalledTimes(0);
    await transport.send(ERROR_ENVELOPE);

    expect(headers.get).toHaveBeenCalledTimes(2);
    expect(headers.get).toHaveBeenCalledWith('X-Sentry-Rate-Limits');
    expect(headers.get).toHaveBeenCalledWith('Retry-After');
  });

  it('allows for custom options to be passed in', async () => {
    const mockFetch = vi.fn(() =>
      Promise.resolve({
        headers: new Headers(),
        status: 200,
        text: () => Promise.resolve({}),
      }),
    ) as unknown as typeof window.fetch;

    const REQUEST_OPTIONS: RequestInit = {
      referrerPolicy: 'strict-origin',
      keepalive: false,
      referrer: 'http://example.org',
    };

    const transport = makeFetchTransport(
      { ...DEFAULT_FETCH_TRANSPORT_OPTIONS, compression: false, fetchOptions: REQUEST_OPTIONS },
      mockFetch,
    );

    await transport.send(ERROR_ENVELOPE);
    expect(mockFetch).toHaveBeenLastCalledWith(DEFAULT_FETCH_TRANSPORT_OPTIONS.url, {
      body: serializeEnvelope(ERROR_ENVELOPE),
      method: 'POST',
      ...REQUEST_OPTIONS,
    });
  });

  it('handles when native fetch implementation returns undefined', async () => {
    const mockFetch = vi.fn(() => undefined) as unknown as typeof window.fetch;
    const transport = makeFetchTransport(DEFAULT_FETCH_TRANSPORT_OPTIONS, mockFetch);

    expect(mockFetch).toHaveBeenCalledTimes(0);
    await expect(() => transport.send(ERROR_ENVELOPE)).rejects.toThrow(
      "Cannot read properties of undefined (reading 'status')",
    );
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('handles when native fetch implementation is undefined', async () => {
    vi.mock('@sentry/browser-utils', async importOriginal => ({
      ...(await importOriginal()),
      getNativeImplementation: () => undefined,
    }));

    const transport = makeFetchTransport(DEFAULT_FETCH_TRANSPORT_OPTIONS);

    await expect(() => transport.send(ERROR_ENVELOPE)).rejects.toThrow('nativeFetch is not a function');
  });

  it('correctly sets keepalive flag', async () => {
    const mockFetch = vi.fn(() =>
      Promise.resolve({
        headers: new Headers(),
        status: 200,
        text: () => Promise.resolve({}),
      }),
    ) as unknown as typeof window.fetch;

    const REQUEST_OPTIONS: RequestInit = {
      referrerPolicy: 'strict-origin',
      referrer: 'http://example.org',
    };

    const transport = makeFetchTransport(
      { ...DEFAULT_FETCH_TRANSPORT_OPTIONS, fetchOptions: REQUEST_OPTIONS, compression: false },
      mockFetch,
    );

    const promises: PromiseLike<unknown>[] = [];
    for (let i = 0; i < 30; i++) {
      promises.push(transport.send(LARGE_ERROR_ENVELOPE));
    }

    await Promise.all(promises);

    for (let i = 1; i <= 30; i++) {
      // After 7 requests, we hit the total limit of >64kb of size
      // Starting there, keepalive should be false
      const keepalive = i < 7;
      expect(mockFetch).toHaveBeenNthCalledWith(i, expect.any(String), expect.objectContaining({ keepalive }));
    }

    (mockFetch as Mock).mockClear();

    // Limit resets when requests have resolved
    // Now try based on # of pending requests
    const promises2 = [];
    for (let i = 0; i < 20; i++) {
      promises2.push(transport.send(ERROR_ENVELOPE));
    }

    await Promise.all(promises2);

    for (let i = 1; i <= 20; i++) {
      const keepalive = i < 15;
      expect(mockFetch).toHaveBeenNthCalledWith(i, expect.any(String), expect.objectContaining({ keepalive }));
    }
  });

  describe('compression', () => {
    function makeMockFetch() {
      return vi.fn(() =>
        Promise.resolve({
          headers: new Headers(),
          status: 200,
          text: () => Promise.resolve({}),
        }),
      ) as unknown as Mock & typeof window.fetch;
    }

    function lastRequest(mockFetch: Mock): RequestInit {
      return mockFetch.mock.lastCall?.[1] as RequestInit;
    }

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('gzips string bodies', async () => {
      const mockFetch = makeMockFetch();
      const transport = makeFetchTransport({ ...DEFAULT_FETCH_TRANSPORT_OPTIONS, headers: { foo: 'bar' } }, mockFetch);

      await transport.send(LARGE_ERROR_ENVELOPE);

      const request = lastRequest(mockFetch);
      const body = request.body as Uint8Array;
      expect(gunzipSync(body).toString()).toBe(serializeEnvelope(LARGE_ERROR_ENVELOPE));
      expect(body.length).toBeLessThan(serializeEnvelope(LARGE_ERROR_ENVELOPE).length / 10);
      const headers = request.headers as globalThis.Headers;
      expect(headers.get('Content-Encoding')).toBe('gzip');
      expect(headers.get('foo')).toBe('bar');
    });

    it.each([415, 400])('sends uncompressed from then on when a tunnel answers %s', async status => {
      const mockFetch = makeMockFetch();
      mockFetch.mockResolvedValueOnce({ headers: new Headers(), status });
      const transport = makeFetchTransport(
        { ...DEFAULT_FETCH_TRANSPORT_OPTIONS, tunnel: '/tunnel', compression: 'gzip' },
        mockFetch,
      );

      await transport.send(ERROR_ENVELOPE);
      await transport.send(ERROR_ENVELOPE);

      expect(mockFetch).toHaveBeenCalledTimes(3);
      expect(mockFetch.mock.calls.map(([, init]) => (init as RequestInit).body)).toEqual([
        expect.any(Uint8Array),
        serializeEnvelope(ERROR_ENVELOPE),
        serializeEnvelope(ERROR_ENVELOPE),
      ]);
    });

    it('keeps compressing when Sentry answers 400', async () => {
      const mockFetch = makeMockFetch();
      mockFetch.mockResolvedValueOnce({ headers: new Headers(), status: 400 });
      const transport = makeFetchTransport(DEFAULT_FETCH_TRANSPORT_OPTIONS, mockFetch);

      await transport.send(ERROR_ENVELOPE);
      await transport.send(ERROR_ENVELOPE);

      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(lastRequest(mockFetch).body).toEqual(expect.any(Uint8Array));
    });

    it('keeps the content encoding when `fetchOptions` sets headers', async () => {
      const mockFetch = makeMockFetch();
      const transport = makeFetchTransport(
        { ...DEFAULT_FETCH_TRANSPORT_OPTIONS, fetchOptions: { headers: { foo: 'bar' } } },
        mockFetch,
      );

      await transport.send(LARGE_ERROR_ENVELOPE);

      const headers = lastRequest(mockFetch).headers as globalThis.Headers;
      expect(headers.get('Content-Encoding')).toBe('gzip');
      expect(headers.get('foo')).toBe('bar');
    });

    it.each([
      ['when `compression` is false', { ...DEFAULT_FETCH_TRANSPORT_OPTIONS, compression: false }, LARGE_ERROR_ENVELOPE],
      [
        'when a tunnel is set',
        { ...DEFAULT_FETCH_TRANSPORT_OPTIONS, tunnel: 'https://example.com/tunnel' },
        LARGE_ERROR_ENVELOPE,
      ],
    ] as const)('does not compress %s', async (_, options, envelope) => {
      const mockFetch = makeMockFetch();
      const transport = makeFetchTransport(options, mockFetch);

      await transport.send(envelope);

      expect(lastRequest(mockFetch).body).toBe(serializeEnvelope(envelope));
      expect(lastRequest(mockFetch).headers).toBeUndefined();
    });

    it('compresses through a tunnel when `compression` is gzip', async () => {
      const mockFetch = makeMockFetch();
      const transport = makeFetchTransport(
        { ...DEFAULT_FETCH_TRANSPORT_OPTIONS, tunnel: 'https://example.com/tunnel', compression: 'gzip' },
        mockFetch,
      );

      await transport.send(LARGE_ERROR_ENVELOPE);

      expect((lastRequest(mockFetch).headers as globalThis.Headers).get('Content-Encoding')).toBe('gzip');
    });

    it('does not compress binary bodies', async () => {
      const replayEnvelope = createEnvelope<ReplayEnvelope>({ event_id: 'aa3ff046696b4bc6b609ce6d28fde9e2' }, [
        [{ type: 'replay_recording', length: 2000 }, new Uint8Array(2000)],
      ] as unknown as ReplayEnvelope[1]);
      const mockFetch = makeMockFetch();
      const transport = makeFetchTransport(DEFAULT_FETCH_TRANSPORT_OPTIONS, mockFetch);

      await transport.send(replayEnvelope);

      expect(lastRequest(mockFetch).body).toEqual(serializeEnvelope(replayEnvelope));
      expect(lastRequest(mockFetch).headers).toBeUndefined();
    });

    it('does not compress while the page is hidden', async () => {
      vi.stubGlobal('document', { visibilityState: 'hidden' });
      const mockFetch = makeMockFetch();
      const transport = makeFetchTransport(DEFAULT_FETCH_TRANSPORT_OPTIONS, mockFetch);

      await transport.send(LARGE_ERROR_ENVELOPE);

      expect(lastRequest(mockFetch).body).toBe(serializeEnvelope(LARGE_ERROR_ENVELOPE));
    });

    it('does not compress without `CompressionStream`', async () => {
      vi.stubGlobal('CompressionStream', undefined);
      const mockFetch = makeMockFetch();
      const transport = makeFetchTransport(DEFAULT_FETCH_TRANSPORT_OPTIONS, mockFetch);

      await transport.send(LARGE_ERROR_ENVELOPE);

      expect(lastRequest(mockFetch).body).toBe(serializeEnvelope(LARGE_ERROR_ENVELOPE));
    });

    it('does not compress in Chrome 80, which sends no preflight for keepalive requests', async () => {
      // Chrome 80 has `CompressionStream` but not `Intl.DisplayNames`.
      vi.stubGlobal('Intl', {});
      const mockFetch = makeMockFetch();
      const transport = makeFetchTransport(DEFAULT_FETCH_TRANSPORT_OPTIONS, mockFetch);
      vi.unstubAllGlobals();

      await transport.send(LARGE_ERROR_ENVELOPE);

      expect(lastRequest(mockFetch).body).toBe(serializeEnvelope(LARGE_ERROR_ENVELOPE));
    });

    it('sends uncompressed when compression fails', async () => {
      vi.stubGlobal(
        'CompressionStream',
        class extends TransformStream {
          constructor() {
            super({
              transform() {
                throw new Error('nope');
              },
            });
          }
        },
      );
      const mockFetch = makeMockFetch();
      const transport = makeFetchTransport(DEFAULT_FETCH_TRANSPORT_OPTIONS, mockFetch);

      await transport.send(LARGE_ERROR_ENVELOPE);

      expect(lastRequest(mockFetch).body).toBe(serializeEnvelope(LARGE_ERROR_ENVELOPE));
    });

    it('sends uncompressed when `CompressionStream` throws on construction', async () => {
      vi.stubGlobal(
        'CompressionStream',
        class {
          constructor() {
            throw new Error('nope');
          }
        },
      );
      const mockFetch = makeMockFetch();
      const transport = makeFetchTransport(DEFAULT_FETCH_TRANSPORT_OPTIONS, mockFetch);

      await transport.send(LARGE_ERROR_ENVELOPE);

      expect(lastRequest(mockFetch).body).toBe(serializeEnvelope(LARGE_ERROR_ENVELOPE));
      expect(new Headers(lastRequest(mockFetch).headers).get('Content-Encoding')).toBeNull();
    });

    it('sends uncompressed when `Response` has no body stream', async () => {
      const NativeResponse = Response;
      vi.stubGlobal(
        'Response',
        class extends NativeResponse {
          get body() {
            return null;
          }
        },
      );
      const mockFetch = makeMockFetch();
      const transport = makeFetchTransport(DEFAULT_FETCH_TRANSPORT_OPTIONS, mockFetch);

      await transport.send(LARGE_ERROR_ENVELOPE);

      expect(lastRequest(mockFetch).body).toBe(serializeEnvelope(LARGE_ERROR_ENVELOPE));
    });
  });
});
