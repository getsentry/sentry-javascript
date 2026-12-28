import {
  HTTP_ROUTE,
  SENTRY_SEGMENT_NAME_SOURCE,
  SERVER_ADDRESS,
  URL_PATH_PARAMETER_KEY_BASE,
} from '@sentry/conventions/attributes';
import type { AggregationCounts, Envelope, RequestEventData } from '@sentry/core';
import * as SentryCore from '@sentry/core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import type { BunOptions } from '../../src';
import { bunServerIntegration, getDefaultIntegrationsWithoutPerformance, init } from '../../src';
import { instrumentBunServe } from '../../src/integrations/bunserver';

describe('Bun Serve Integration', () => {
  // Response headers are only set on sampled spans.
  const mockSpan = new SentryCore.SentrySpan({ name: 'test span', sampled: true });
  const setAttributesSpy = spyOn(mockSpan, 'setAttributes');
  const setStatusSpy = spyOn(mockSpan, 'setStatus');
  const captureExceptionSpy = spyOn(SentryCore, 'captureException');
  const continueTraceSpy = spyOn(SentryCore, 'continueTrace');
  const endSpanSpy = spyOn(mockSpan, 'end');
  const startSpanSpy = spyOn(SentryCore, 'startSpanManual').mockImplementation((_opts, cb) => {
    return cb(mockSpan as unknown as SentryCore.Span, () => mockSpan.end());
  });

  const setupClient = (options?: BunOptions): void => {
    SentryCore.getCurrentScope().setClient(undefined);
    init({
      dsn: 'https://username@domain/123',
      defaultIntegrations: false,
      // Spans follow the client's tracing configuration.
      tracesSampleRate: 1,
      transport: () =>
        SentryCore.createTransport({ recordDroppedEvent: () => undefined }, () => SentryCore.resolvedSyncPromise({})),
      ...options,
    });
  };

  beforeAll(() => {
    instrumentBunServe();
  });

  beforeEach(() => {
    startSpanSpy.mockClear();
    endSpanSpy.mockReset();
    continueTraceSpy.mockClear();
    setAttributesSpy.mockClear();
    setStatusSpy.mockClear();
    captureExceptionSpy.mockClear();
    // Header attributes are only collected while a client is active, so every test sets up its own instead of
    // relying on one leaking in from whichever test file `bun test` happened to run first.
    setupClient();
  });

  // Fun fact: Bun = 2 21 14 :)
  let port: number = 22114;

  afterEach(() => {
    SentryCore.getCurrentScope().setClient(undefined);
    // Don't reuse the port; Bun server stops lazily so tests may accidentally hit a server still closing from a
    // previous test
    port += 1;
  });

  // The spies replace `@sentry/core` exports for all test files that `bun test` runs after this one
  afterAll(() => {
    captureExceptionSpy.mockRestore();
    continueTraceSpy.mockRestore();
    startSpanSpy.mockRestore();
  });

  test.each(['fetch', 'route'])(
    'keeps a streaming %s response span open until the last chunk is consumed',
    async mode => {
      let controller: ReadableStreamDefaultController<Uint8Array>;
      const source = new ReadableStream<Uint8Array>({
        start(value) {
          controller = value;
        },
      });
      const ended = new Promise<void>(resolve => endSpanSpy.mockImplementation(() => resolve()));
      const handler = () =>
        new Response(source, { status: 201, headers: { 'content-type': 'text/event-stream', 'x-stream': 'events' } });
      const server = Bun.serve({
        port,
        ...(mode === 'fetch' ? { fetch: handler } : { routes: { '/events': { GET: handler } } }),
      });
      try {
        controller!.enqueue(new TextEncoder().encode('data: first\n\n'));
        const response = await fetch(`http://localhost:${port}/events`);
        const reader = response.body!.getReader();
        expect(response.status).toBe(201);
        expect(response.headers.get('x-stream')).toBe('events');
        expect(new TextDecoder().decode((await reader.read()).value)).toBe('data: first\n\n');
        expect(endSpanSpy).toHaveBeenCalledTimes(0);

        controller!.enqueue(new TextEncoder().encode('data: last\n\n'));
        controller!.close();
        expect(new TextDecoder().decode((await reader.read()).value)).toBe('data: last\n\n');
        expect((await reader.read()).done).toBe(true);
        await ended;
        expect(endSpanSpy).toHaveBeenCalledTimes(1);
      } finally {
        await server.stop(true);
      }
    },
  );

  test('lets the fetch handler upgrade a request to a WebSocket', async () => {
    const server = Bun.serve({
      port,
      fetch(request, server) {
        if (server.upgrade(request)) {
          return undefined;
        }
        return new Response('no upgrade', { status: 400 });
      },
      websocket: {
        message(ws, message) {
          ws.send(`echo: ${message}`);
        },
      },
    });
    try {
      const ws = new WebSocket(`ws://localhost:${port}/socket`);
      const reply = await new Promise<string>((resolve, reject) => {
        ws.onopen = () => ws.send('hello');
        ws.onmessage = event => resolve(String(event.data));
        ws.onerror = () => reject(new Error('WebSocket failed'));
      });
      ws.close();

      expect(reply).toBe('echo: hello');
      expect(captureExceptionSpy).not.toHaveBeenCalled();
    } finally {
      await server.stop(true);
    }
  });

  test.each(['client disconnected', new Error('client disconnected')])(
    'ends the span without capturing a cancelled stream: %s',
    async reason => {
      let cancelled: unknown;
      const ended = new Promise<void>(resolve => endSpanSpy.mockImplementation(() => resolve()));
      const source = new ReadableStream<Uint8Array>({
        cancel(reason) {
          cancelled = reason;
        },
      });
      const server = Bun.serve({
        port,
        fetch: () => new Response(source, { headers: { 'content-type': 'text/event-stream' } }),
      });
      try {
        const response = await server.fetch(new Request(`http://localhost:${port}/events`));
        const reader = response.body!.getReader();
        const pendingRead = reader.read();
        await reader.cancel(reason);
        expect(await pendingRead).toEqual({ done: true, value: undefined });
        await ended;
        expect(cancelled).toBe(reason);
        expect(endSpanSpy).toHaveBeenCalledTimes(1);
        expect(captureExceptionSpy).not.toHaveBeenCalled();
        expect(setStatusSpy).not.toHaveBeenCalledWith({
          code: SentryCore.SPAN_STATUS_ERROR,
          message: 'internal_error',
        });
      } finally {
        await server.stop(true);
      }
    },
  );

  test('preserves backpressure instead of reading ahead of the response consumer', async () => {
    let pulls = 0;
    const source = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulls += 1;
          controller.enqueue(new TextEncoder().encode(`data: ${pulls}\n\n`));
        },
      },
      { highWaterMark: 0 },
    );
    const server = Bun.serve({
      port,
      fetch: () => new Response(source, { headers: { 'content-type': 'text/event-stream' } }),
    });
    try {
      const response = await server.fetch(new Request(`http://localhost:${port}/events`));
      expect(pulls).toBe(0);
      const reader = response.body!.getReader();
      expect(new TextDecoder().decode((await reader.read()).value)).toBe('data: 1\n\n');
      expect(pulls).toBe(1);
      expect(endSpanSpy).not.toHaveBeenCalled();

      await reader.cancel();
      expect(endSpanSpy).toHaveBeenCalledTimes(1);
      expect(captureExceptionSpy).not.toHaveBeenCalled();
    } finally {
      await server.stop(true);
    }
  });

  test('captures a response stream error and marks its span as failed', async () => {
    let controller: ReadableStreamDefaultController<Uint8Array>;
    const ended = new Promise<void>(resolve => endSpanSpy.mockImplementation(() => resolve()));
    const source = new ReadableStream<Uint8Array>({
      start(value) {
        controller = value;
      },
    });
    const server = Bun.serve({
      port,
      fetch: () => new Response(source, { headers: { 'content-type': 'application/x-ndjson' } }),
    });
    try {
      const response = await server.fetch(new Request(`http://localhost:${port}/events`));
      const error = new Error('stream interrupted');
      controller!.error(error);
      await ended;
      await expect(response.text()).rejects.toBe(error);
      expect(captureExceptionSpy).toHaveBeenCalledTimes(1);
      expect(captureExceptionSpy).toHaveBeenCalledWith(error, {
        mechanism: { type: 'auto.http.bun.serve', handled: false },
      });
      expect(setStatusSpy).toHaveBeenCalledWith({ code: SentryCore.SPAN_STATUS_ERROR, message: 'internal_error' });
      expect(endSpanSpy).toHaveBeenCalledTimes(1);
    } finally {
      await server.stop(true);
    }
  });

  test('ends a non-streaming response span before the body is consumed', async () => {
    const server = Bun.serve({ port, fetch: () => Response.json({ ok: true }) });
    try {
      const response = await server.fetch(new Request(`http://localhost:${port}/status`));
      expect(endSpanSpy).toHaveBeenCalledTimes(1);
      expect(await response.json()).toEqual({ ok: true });
      expect(endSpanSpy).toHaveBeenCalledTimes(1);
    } finally {
      await server.stop(true);
    }
  });

  test('generates a transaction around a request', async () => {
    const server = Bun.serve({
      async fetch(_req) {
        return new Response('Bun!', { headers: new Headers({ 'x-custom': 'value' }) });
      },
      port,
    });
    await fetch(`http://localhost:${port}/users?id=123`);
    await server.stop();

    expect(startSpanSpy).toHaveBeenCalledTimes(1);
    expect(startSpanSpy).toHaveBeenLastCalledWith(
      {
        attributes: expect.objectContaining({
          'sentry.op': 'http.server',
          'sentry.origin': 'auto.http.bun.serve',
          'http.request.method': 'GET',
          'sentry.segment.name.source': 'url',
          'url.query': 'id=123',
          'url.path': '/users',
          'url.full': `http://localhost:${port}/users?id=123`,
          'url.port': port,
          'url.scheme': 'http',
          [SERVER_ADDRESS]: 'localhost',
          'http.request.header.accept': ['*/*'],
          'http.request.header.accept-encoding': ['gzip, deflate, br, zstd'],
          'http.request.header.connection': ['keep-alive'],
          'http.request.header.host': [expect.any(String)],
          'http.request.header.user-agent': [expect.stringContaining('Bun')],
        }),
        name: 'GET',
      },
      expect.any(Function),
    );

    expect(setAttributesSpy).toHaveBeenCalledWith({
      'http.response.header.x-custom': ['value'],
    });
  });

  test('generates a post transaction', async () => {
    const server = Bun.serve({
      async fetch(_req) {
        return new Response('Bun!');
      },
      port,
    });

    await fetch(`http://localhost:${port}/`, {
      method: 'POST',
    });

    await server.stop();

    expect(startSpanSpy).toHaveBeenCalledTimes(1);
    expect(startSpanSpy).toHaveBeenLastCalledWith(
      {
        attributes: expect.objectContaining({
          'sentry.op': 'http.server',
          'sentry.origin': 'auto.http.bun.serve',
          'http.request.method': 'POST',
          [SENTRY_SEGMENT_NAME_SOURCE]: 'route',
          'url.path': '/',
          'url.full': `http://localhost:${port}/`,
          'url.port': port,
          'url.scheme': 'http',
          [SERVER_ADDRESS]: 'localhost',
          'http.request.header.accept': ['*/*'],
          'http.request.header.accept-encoding': ['gzip, deflate, br, zstd'],
          'http.request.header.connection': ['keep-alive'],
          'http.request.header.content-length': ['0'],
          'http.request.header.host': [expect.any(String)],
          'http.request.header.user-agent': [expect.stringContaining('Bun')],
        }),
        name: 'POST /',
      },
      expect.any(Function),
    );
  });

  test('generates a QUERY transaction with a request body', async () => {
    const server = Bun.serve({
      async fetch(req) {
        return new Response(await req.text());
      },
      port,
    });

    const response = await fetch(`http://localhost:${port}/search`, {
      method: 'QUERY',
      body: JSON.stringify({ query: 'bun' }),
    });
    expect(await response.json()).toEqual({ query: 'bun' });

    await server.stop();

    expect(startSpanSpy).toHaveBeenCalledTimes(1);
    expect(startSpanSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        attributes: expect.objectContaining({
          'sentry.op': 'http.server',
          'http.request.method': 'QUERY',
        }),
        name: 'QUERY',
      }),
      expect.any(Function),
    );
  });

  test('continues a trace', async () => {
    const TRACE_ID = '12312012123120121231201212312012';
    const PARENT_SPAN_ID = '1121201211212012';
    const PARENT_SAMPLED = '1';

    const SENTRY_TRACE_HEADER = `${TRACE_ID}-${PARENT_SPAN_ID}-${PARENT_SAMPLED}`;
    const SENTRY_BAGGAGE_HEADER = 'sentry-sample_rand=0.42,sentry-environment=production';

    const server = Bun.serve({
      async fetch(_req) {
        return new Response('Bun!');
      },
      port,
    });

    // Make request with trace headers
    await fetch(`http://localhost:${port}/`, {
      headers: {
        'sentry-trace': SENTRY_TRACE_HEADER,
        baggage: SENTRY_BAGGAGE_HEADER,
      },
    });

    await server.stop();

    // Verify continueTrace was called with the correct headers
    expect(continueTraceSpy).toHaveBeenCalledTimes(1);
    expect(continueTraceSpy).toHaveBeenCalledWith(
      {
        sentryTrace: SENTRY_TRACE_HEADER,
        baggage: SENTRY_BAGGAGE_HEADER,
      },
      expect.any(Function),
    );

    // Verify a span was created
    expect(startSpanSpy).toHaveBeenCalledTimes(1);
  });

  test('includes HTTP request headers as span attributes', async () => {
    setupClient({ defaultIntegrations: getDefaultIntegrationsWithoutPerformance() });
    const server = Bun.serve({
      async fetch(_req) {
        return new Response('Headers test!');
      },
      port,
    });

    // Make request with custom headers
    await fetch(`http://localhost:${port}/api/test`, {
      method: 'POST',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Content-Type': 'application/json',
        'X-Custom-Header': 'custom-value',
        Accept: 'application/json, text/plain',
        Authorization: 'Bearer token123',
      },
      body: JSON.stringify({ test: 'data' }),
    });

    await server.stop();

    // Verify span was created with header attributes
    expect(startSpanSpy).toHaveBeenCalledTimes(1);
    expect(startSpanSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        attributes: expect.objectContaining({
          'sentry.op': 'http.server',
          'sentry.origin': 'auto.http.bun.serve',
          'http.request.method': 'POST',
          'sentry.segment.name.source': 'url',
          'url.path': '/api/test',
          'url.full': `http://localhost:${port}/api/test`,
          'url.port': port,
          'url.scheme': 'http',
          [SERVER_ADDRESS]: 'localhost',
          // HTTP headers as span attributes following OpenTelemetry semantic conventions
          'http.request.header.user-agent': ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'],
          'http.request.header.content-type': ['application/json'],
          'http.request.header.x-custom-header': ['custom-value'],
          'http.request.header.accept': ['application/json, text/plain'],
          'http.request.header.accept-encoding': ['gzip, deflate, br, zstd'],
          'http.request.header.connection': ['keep-alive'],
          'http.request.header.content-length': ['15'],
          'http.request.header.host': [expect.any(String)],
          'http.request.header.baggage': [expect.any(String)],
          'http.request.header.sentry-trace': [expect.any(String)],
        }),
        name: 'POST',
      }),
      expect.any(Function),
    );
  });

  test('skips span creation for OPTIONS and HEAD requests', async () => {
    const server = Bun.serve({
      async fetch(_req) {
        return new Response('Bun!');
      },
      port,
    });

    // Make OPTIONS request
    const optionsResponse = await fetch(`http://localhost:${port}/`, {
      method: 'OPTIONS',
    });
    expect(await optionsResponse.text()).toBe('Bun!');

    // Make HEAD request
    const headResponse = await fetch(`http://localhost:${port}/`, {
      method: 'HEAD',
    });
    expect(await headResponse.text()).toBe('');

    // Verify no spans were created
    expect(startSpanSpy).not.toHaveBeenCalled();

    // Make a GET request to verify spans are still created for other methods
    const getResponse = await fetch(`http://localhost:${port}/`);
    expect(await getResponse.text()).toBe('Bun!');
    expect(startSpanSpy).toHaveBeenCalledTimes(1);

    await server.stop();
  });

  test('handles route parameters correctly', async () => {
    const server = Bun.serve({
      routes: {
        '/users/:id': req => {
          return new Response(`User ${req.params.id}`);
        },
      },
      port,
    });

    // Make request to parameterized route
    const response = await fetch(`http://localhost:${port}/users/123`);
    expect(await response.text()).toBe('User 123');

    // Verify span was created with correct attributes
    expect(startSpanSpy).toHaveBeenCalledTimes(1);
    expect(startSpanSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        attributes: expect.objectContaining({
          'sentry.op': 'http.server',
          'sentry.origin': 'auto.http.bun.serve',
          'http.request.method': 'GET',
          'sentry.segment.name.source': 'route',
          [HTTP_ROUTE]: '/users/:id',
          [`${URL_PATH_PARAMETER_KEY_BASE}.id`]: '123',
          'url.path': '/users/123',
          'url.full': `http://localhost:${port}/users/123`,
          'url.port': port,
          'url.scheme': 'http',
          [SERVER_ADDRESS]: 'localhost',
        }),
        name: 'GET /users/:id',
      }),
      expect.any(Function),
    );

    await server.stop();
  });

  test('sets http.route for a route without parameters', async () => {
    const server = Bun.serve({
      routes: {
        '/api/health': () => new Response('ok'),
      },
      port,
    });

    const response = await fetch(`http://localhost:${port}/api/health`);
    expect(await response.text()).toBe('ok');

    expect(startSpanSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        attributes: expect.objectContaining({
          [SENTRY_SEGMENT_NAME_SOURCE]: 'route',
          [HTTP_ROUTE]: '/api/health',
        }),
        name: 'GET /api/health',
      }),
      expect.any(Function),
    );

    await server.stop();
  });

  test('handles wildcard routes correctly', async () => {
    const server = Bun.serve({
      routes: {
        '/api/*': req => {
          return new Response(`API route: ${req.url}`);
        },
      },
      port,
    });

    // Make request to wildcard route
    const response = await fetch(`http://localhost:${port}/api/users/123`);
    expect(await response.text()).toBe(`API route: http://localhost:${port}/api/users/123`);

    // Verify span was created with correct attributes
    expect(startSpanSpy).toHaveBeenCalledTimes(1);
    expect(startSpanSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        attributes: expect.objectContaining({
          'sentry.op': 'http.server',
          'sentry.origin': 'auto.http.bun.serve',
          'http.request.method': 'GET',
          'sentry.segment.name.source': 'route',
          [HTTP_ROUTE]: '/api/*',
          'url.path': '/api/users/123',
          'url.full': `http://localhost:${port}/api/users/123`,
          'url.port': port,
          'url.scheme': 'http',
          [SERVER_ADDRESS]: 'localhost',
        }),
        name: 'GET /api/*',
      }),
      expect.any(Function),
    );

    await server.stop();
  });

  test('reapplies instrumentation after server reload', async () => {
    const server = Bun.serve({
      async fetch(_req) {
        return new Response('Initial handler');
      },
      port,
    });

    // Verify initial handler works
    const initialResponse = await fetch(`http://localhost:${port}/`);
    expect(await initialResponse.text()).toBe('Initial handler');
    expect(startSpanSpy).toHaveBeenCalledTimes(1);
    startSpanSpy.mockClear();
    endSpanSpy.mockReset();

    // Reload server with new handler
    server.reload({
      async fetch(_req) {
        return new Response('Reloaded handler');
      },
    });

    // Verify new handler works and is instrumented
    const reloadedResponse = await fetch(`http://localhost:${port}/`);
    expect(await reloadedResponse.text()).toBe('Reloaded handler');
    expect(startSpanSpy).toHaveBeenCalledTimes(1);

    await server.stop();
  });

  describe('per-HTTP method routes', () => {
    test('handles GET method correctly', async () => {
      const server = Bun.serve({
        routes: {
          '/api/posts': {
            GET: () => new Response('List posts'),
          },
        },
        port,
      });

      const response = await fetch(`http://localhost:${port}/api/posts`);
      expect(await response.text()).toBe('List posts');
      expect(startSpanSpy).toHaveBeenCalledTimes(1);
      expect(startSpanSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          attributes: expect.objectContaining({
            'sentry.op': 'http.server',
            'sentry.origin': 'auto.http.bun.serve',
            'http.request.method': 'GET',
            'sentry.segment.name.source': 'route',
            'url.path': '/api/posts',
          }),
          name: 'GET /api/posts',
        }),
        expect.any(Function),
      );

      await server.stop();
    });

    test('handles POST method correctly', async () => {
      const server = Bun.serve({
        routes: {
          '/api/posts': {
            POST: async req => {
              const body = (await req.json()) as Record<string, unknown>;
              return Response.json({ created: true, ...body });
            },
          },
        },
        port,
      });

      const response = await fetch(`http://localhost:${port}/api/posts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'New Post' }),
      });
      expect(await response.json()).toEqual({ created: true, title: 'New Post' });
      expect(startSpanSpy).toHaveBeenCalledTimes(1);
      expect(startSpanSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          attributes: expect.objectContaining({
            'sentry.op': 'http.server',
            'sentry.origin': 'auto.http.bun.serve',
            'http.request.method': 'POST',
            'sentry.segment.name.source': 'route',
            'url.path': '/api/posts',
          }),
          name: 'POST /api/posts',
        }),
        expect.any(Function),
      );

      await server.stop();
    });

    test('handles PUT method correctly', async () => {
      const server = Bun.serve({
        routes: {
          '/api/posts': {
            PUT: () => new Response('Update post'),
          },
        },
        port,
      });

      const response = await fetch(`http://localhost:${port}/api/posts`, {
        method: 'PUT',
      });
      expect(await response.text()).toBe('Update post');
      expect(startSpanSpy).toHaveBeenCalledTimes(1);
      expect(startSpanSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          attributes: expect.objectContaining({
            'sentry.op': 'http.server',
            'sentry.origin': 'auto.http.bun.serve',
            'http.request.method': 'PUT',
            'sentry.segment.name.source': 'route',
            'url.path': '/api/posts',
          }),
          name: 'PUT /api/posts',
        }),
        expect.any(Function),
      );

      await server.stop();
    });

    test('handles DELETE method correctly', async () => {
      const server = Bun.serve({
        routes: {
          '/api/posts': {
            DELETE: () => new Response('Delete post'),
          },
        },
        port,
      });

      const response = await fetch(`http://localhost:${port}/api/posts`, {
        method: 'DELETE',
      });
      expect(await response.text()).toBe('Delete post');
      expect(startSpanSpy).toHaveBeenCalledTimes(1);
      expect(startSpanSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          attributes: expect.objectContaining({
            'sentry.op': 'http.server',
            'sentry.origin': 'auto.http.bun.serve',
            'http.request.method': 'DELETE',
            'sentry.segment.name.source': 'route',
            'url.path': '/api/posts',
          }),
          name: 'DELETE /api/posts',
        }),
        expect.any(Function),
      );

      await server.stop();
    });
  });

  describe('data collection', () => {
    test('captures client address, port and protocol by default', async () => {
      const server = Bun.serve({
        async fetch(_req) {
          return new Response('Bun!');
        },
        port,
      });

      await fetch(`http://localhost:${port}/`);

      await server.stop();

      expect(startSpanSpy).toHaveBeenCalledTimes(1);
      expect(startSpanSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          attributes: expect.objectContaining({
            'client.address': expect.stringMatching(/^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/),
            'client.port': expect.any(Number),
            'network.protocol.name': 'http',
          }),
        }),
        expect.any(Function),
      );
    });

    test('captures client address on route handlers', async () => {
      const server = Bun.serve({
        routes: {
          '/users/:id': req => new Response(`User ${req.params.id}`),
        },
        port,
      });

      await fetch(`http://localhost:${port}/users/123`);

      await server.stop();

      expect(startSpanSpy).toHaveBeenCalledTimes(1);
      expect(startSpanSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          attributes: expect.objectContaining({
            'client.address': expect.stringMatching(/^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/),
            'client.port': expect.any(Number),
          }),
        }),
        expect.any(Function),
      );
    });

    test('prefers the first x-forwarded-for address over the socket address, without the socket port', async () => {
      const server = Bun.serve({
        async fetch(_req) {
          return new Response('Bun!');
        },
        port,
      });

      await fetch(`http://localhost:${port}/`, {
        headers: { 'X-Forwarded-For': '203.0.113.7, 10.0.0.1' },
      });

      await server.stop();

      expect(startSpanSpy).toHaveBeenCalledTimes(1);
      expect(startSpanSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          attributes: expect.objectContaining({
            'client.address': '203.0.113.7',
          }),
        }),
        expect.any(Function),
      );
      expect(startSpanSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          attributes: expect.not.objectContaining({
            'client.port': expect.anything(),
          }),
        }),
        expect.any(Function),
      );
    });

    test('reads the client address from other forwarding headers', async () => {
      const server = Bun.serve({
        async fetch(_req) {
          return new Response('Bun!');
        },
        port,
      });

      await fetch(`http://localhost:${port}/`, {
        headers: { 'X-Real-IP': '203.0.113.8' },
      });

      await server.stop();

      expect(startSpanSpy).toHaveBeenCalledTimes(1);
      expect(startSpanSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          attributes: expect.objectContaining({
            'client.address': '203.0.113.8',
          }),
        }),
        expect.any(Function),
      );
    });

    test('falls back to the socket address when the forwarding header is not an IP', async () => {
      const server = Bun.serve({
        async fetch(_req) {
          return new Response('Bun!');
        },
        port,
      });

      await fetch(`http://localhost:${port}/`, {
        headers: { 'X-Forwarded-For': 'unknown' },
      });

      await server.stop();

      expect(startSpanSpy).toHaveBeenCalledTimes(1);
      expect(startSpanSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          attributes: expect.objectContaining({
            'client.address': expect.stringMatching(/^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/),
            'client.port': expect.any(Number),
          }),
        }),
        expect.any(Function),
      );
    });

    test('sets the socket address as the user IP on error events', async () => {
      const events: SentryCore.Event[] = [];
      setupClient({
        integrations: [SentryCore.requestDataIntegration()],
        beforeSend: event => {
          events.push(event);
          return null;
        },
      });

      const server = Bun.serve({
        async fetch(_req) {
          SentryCore.captureException(new Error('Boom'));
          return new Response('Bun!');
        },
        port,
      });

      await fetch(`http://localhost:${port}/`);

      await server.stop();
      await SentryCore.flush();

      expect(events).toEqual([
        expect.objectContaining({
          user: expect.objectContaining({
            ip_address: expect.stringMatching(/^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/),
          }),
        }),
      ]);
    });

    test('does not capture client address when userInfo collection is disabled', async () => {
      setupClient({ dataCollection: { userInfo: false } });

      const server = Bun.serve({
        async fetch(_req) {
          return new Response('Bun!');
        },
        port,
      });

      await fetch(`http://localhost:${port}/`, {
        headers: { 'X-Forwarded-For': '203.0.113.7' },
      });

      await server.stop();

      expect(startSpanSpy).toHaveBeenCalledTimes(1);
      expect(startSpanSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          attributes: expect.not.objectContaining({
            'client.address': expect.anything(),
            'client.port': expect.anything(),
          }),
        }),
        expect.any(Function),
      );
      expect(startSpanSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          attributes: expect.objectContaining({
            'network.protocol.name': 'http',
          }),
        }),
        expect.any(Function),
      );
    });

    test('leaves client address unset when the handler gets no server', async () => {
      const server = Bun.serve({
        async fetch(_req) {
          return new Response('Bun!');
        },
        port,
      });

      // `server.fetch()` calls the handler with the request only.
      const response = await server.fetch(new Request(`http://localhost:${port}/`));

      await server.stop();

      expect(await response.text()).toBe('Bun!');
      expect(startSpanSpy).toHaveBeenCalledTimes(1);
      expect(startSpanSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          attributes: expect.not.objectContaining({
            'client.address': expect.anything(),
            'client.port': expect.anything(),
          }),
        }),
        expect.any(Function),
      );
      expect(startSpanSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          attributes: expect.objectContaining({ 'network.protocol.name': 'http' }),
        }),
        expect.any(Function),
      );
    });

    test('keeps PII request headers when dataCollection enables full header collection', async () => {
      setupClient({ dataCollection: { httpHeaders: { request: true, response: true } } });

      const server = Bun.serve({
        async fetch(_req) {
          return new Response('Bun!');
        },
        port,
      });

      await fetch(`http://localhost:${port}/`, {
        headers: { 'X-Forwarded-For': '203.0.113.7' },
      });

      await server.stop();

      expect(startSpanSpy).toHaveBeenCalledTimes(1);
      expect(startSpanSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          attributes: expect.objectContaining({
            'http.request.header.x-forwarded-for': ['203.0.113.7'],
          }),
        }),
        expect.any(Function),
      );
    });

    test('filters request headers according to the dataCollection deny list', async () => {
      // Deny a header that is not part of the built-in sensitive snippets, so the assertion proves
      // the deny list is applied (the header would otherwise be collected by default).
      setupClient({ dataCollection: { httpHeaders: { request: { deny: ['x-internal'] } } } });

      const server = Bun.serve({
        async fetch(_req) {
          return new Response('Bun!');
        },
        port,
      });

      await fetch(`http://localhost:${port}/`, {
        headers: { 'X-Internal': 'internal-value', 'X-Public': 'public-value' },
      });

      await server.stop();

      expect(startSpanSpy).toHaveBeenCalledTimes(1);
      expect(startSpanSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          attributes: expect.objectContaining({
            'http.request.header.x-internal': ['[Filtered]'],
            'http.request.header.x-public': ['public-value'],
          }),
        }),
        expect.any(Function),
      );
    });

    test('filters always-sensitive request headers even when collection is permissive', async () => {
      setupClient({ dataCollection: { httpHeaders: { request: true } } });

      const server = Bun.serve({
        async fetch(_req) {
          return new Response('Bun!');
        },
        port,
      });

      await fetch(`http://localhost:${port}/`, {
        headers: { Authorization: 'Bearer supersecret-token' },
      });

      await server.stop();

      expect(startSpanSpy).toHaveBeenCalledTimes(1);
      expect(startSpanSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          attributes: expect.objectContaining({
            'http.request.header.authorization': ['[Filtered]'],
          }),
        }),
        expect.any(Function),
      );
    });

    test('applies the dataCollection response header collection behavior', async () => {
      setupClient({ dataCollection: { httpHeaders: { response: { deny: ['x-internal'] } } } });

      const server = Bun.serve({
        async fetch(_req) {
          return new Response('Bun!', {
            headers: new Headers({ 'x-internal': 'internal-value', 'x-public': 'public-value' }),
          });
        },
        port,
      });

      await fetch(`http://localhost:${port}/`);

      await server.stop();

      expect(setAttributesSpy).toHaveBeenCalledTimes(1);
      expect(setAttributesSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          'http.response.header.x-internal': ['[Filtered]'],
          'http.response.header.x-public': ['public-value'],
        }),
      );
    });
  });

  describe('request bodies', () => {
    const captureBodySpy = spyOn(SentryCore, 'captureBodyFromWinterCGRequest');

    beforeEach(() => {
      captureBodySpy.mockClear();
    });

    // Serves one request and returns the `normalizedRequest` the handler saw on its isolation scope. The body is
    // read after the SDK has had its turn, so this also proves capturing does not consume it.
    async function serveAndCapture(path: string, requestInit: RequestInit): Promise<RequestEventData | undefined> {
      let normalizedRequest: RequestEventData | undefined;
      const server = Bun.serve({
        async fetch(req) {
          normalizedRequest = SentryCore.getIsolationScope().getScopeData().sdkProcessingMetadata.normalizedRequest;
          return new Response(await req.text());
        },
        port,
      });

      const response = await fetch(`http://localhost:${port}${path}`, requestInit);
      expect(await response.text()).toBe(typeof requestInit.body === 'string' ? requestInit.body : '');

      await server.stop();
      return normalizedRequest;
    }

    test('normalizes the request like the other WinterCG runtimes', async () => {
      const normalizedRequest = await serveAndCapture('/users?id=123&sort=asc', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain', 'X-Custom-Header': 'custom-value' },
        body: 'hello',
      });

      expect(normalizedRequest).toEqual({
        method: 'POST',
        url: `http://localhost:${port}/users?id=123&sort=asc`,
        // No leading `?`, matching `winterCGRequestToRequestData` on Deno and Cloudflare
        query_string: 'id=123&sort=asc',
        headers: expect.objectContaining({
          'content-type': 'text/plain',
          'x-custom-header': 'custom-value',
          'content-length': '5',
        }),
        data: 'hello',
      });
    });

    test('captures incoming request bodies by default', async () => {
      const body = JSON.stringify({ username: 'test', action: 'login' });
      const normalizedRequest = await serveAndCapture('/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      });

      expect(captureBodySpy).toHaveBeenCalledTimes(1);
      expect(captureBodySpy).toHaveBeenCalledWith(expect.any(Request), expect.any(SentryCore.Scope), 'medium');
      expect(normalizedRequest?.data).toBe(body);
    });

    test('captures bodies on route handlers', async () => {
      let normalizedRequest: RequestEventData | undefined;
      const server = Bun.serve({
        routes: {
          '/api/posts': {
            POST: async req => {
              normalizedRequest = SentryCore.getIsolationScope().getScopeData().sdkProcessingMetadata.normalizedRequest;
              return new Response(await req.text());
            },
          },
        },
        port,
      });

      const response = await fetch(`http://localhost:${port}/api/posts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{"title":"New Post"}',
      });
      expect(await response.text()).toBe('{"title":"New Post"}');
      await server.stop();

      expect(normalizedRequest?.data).toBe('{"title":"New Post"}');
    });

    test('does not read bodies of GET requests', async () => {
      const normalizedRequest = await serveAndCapture('/users', { method: 'GET' });

      expect(captureBodySpy).not.toHaveBeenCalled();
      expect(normalizedRequest?.method).toBe('GET');
      expect(normalizedRequest?.data).toBeUndefined();
    });

    test('truncates bodies larger than the default medium size', async () => {
      const body = 'a'.repeat(10_001);
      const normalizedRequest = await serveAndCapture('/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body,
      });

      expect(normalizedRequest?.data).toBe(`${'a'.repeat(9_997)}...`);
    });

    test('does not capture bodies when dataCollection.httpBodies excludes incoming requests', async () => {
      setupClient({ dataCollection: { httpBodies: [] } });

      const normalizedRequest = await serveAndCapture('/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{"secret":"do-not-capture"}',
      });

      expect(captureBodySpy).not.toHaveBeenCalled();
      expect(normalizedRequest?.data).toBeUndefined();
    });

    test('an explicit maxRequestBodySize overrides disabled body collection', async () => {
      setupClient({
        dataCollection: { httpBodies: [] },
        integrations: [bunServerIntegration({ maxRequestBodySize: 'small' })],
      });

      const normalizedRequest = await serveAndCapture('/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: 'a'.repeat(1_001),
      });

      expect(captureBodySpy).toHaveBeenCalledWith(expect.any(Request), expect.any(SentryCore.Scope), 'small');
      expect(normalizedRequest?.data).toBe(`${'a'.repeat(997)}...`);
    });

    test('an explicit none overrides enabled body collection', async () => {
      setupClient({
        dataCollection: { httpBodies: ['incomingRequest'] },
        integrations: [bunServerIntegration({ maxRequestBodySize: 'none' })],
      });

      const normalizedRequest = await serveAndCapture('/login', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: 'do-not-capture',
      });

      expect(captureBodySpy).not.toHaveBeenCalled();
      expect(normalizedRequest?.data).toBeUndefined();
    });

    test('always captures bodies beyond the medium size', async () => {
      setupClient({ integrations: [bunServerIntegration({ maxRequestBodySize: 'always' })] });

      const body = 'a'.repeat(20_000);
      const normalizedRequest = await serveAndCapture('/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body,
      });

      expect(captureBodySpy).toHaveBeenCalledWith(expect.any(Request), expect.any(SentryCore.Scope), 'always');
      expect(normalizedRequest?.data).toBe(body);
    });

    test('skips non-textual bodies', async () => {
      const normalizedRequest = await serveAndCapture('/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: 'binary-ish',
      });

      expect(normalizedRequest?.data).toBeUndefined();
    });
  });

  describe('options', () => {
    const captureBodySpy = spyOn(SentryCore, 'captureBodyFromWinterCGRequest');

    beforeEach(() => {
      captureBodySpy.mockClear();
    });

    test('does not capture request bodies that ignoreRequestBody matches', async () => {
      const ignoreRequestBody = (url: string, request: Request): boolean =>
        url.endsWith('/upload?id=1') && request.method === 'POST';
      setupClient({ integrations: [bunServerIntegration({ ignoreRequestBody })] });
      const server = Bun.serve({ port, fetch: async req => new Response(await req.text()) });
      try {
        const ignored = await fetch(`http://localhost:${port}/upload?id=1`, { method: 'POST', body: 'secret' });
        expect(await ignored.text()).toBe('secret');
        expect(captureBodySpy).not.toHaveBeenCalled();

        const captured = await fetch(`http://localhost:${port}/login`, { method: 'POST', body: 'hello' });
        expect(await captured.text()).toBe('hello');
        expect(captureBodySpy).toHaveBeenCalledTimes(1);
      } finally {
        await server.stop(true);
      }
    });

    test('does not capture the body and still responds when ignoreRequestBody throws', async () => {
      setupClient({
        integrations: [
          bunServerIntegration({
            ignoreRequestBody: () => {
              throw new Error('filter failed');
            },
          }),
        ],
      });
      const server = Bun.serve({ port, fetch: async req => new Response(await req.text()) });
      try {
        const response = await fetch(`http://localhost:${port}/login`, { method: 'POST', body: 'secret' });
        expect(await response.text()).toBe('secret');
        expect(captureBodySpy).not.toHaveBeenCalled();
        expect(captureExceptionSpy).not.toHaveBeenCalled();
      } finally {
        await server.stop(true);
      }
    });

    test('does not create spans for requests that ignoreIncomingRequests matches', async () => {
      const urlPaths: string[] = [];
      setupClient({
        integrations: [
          bunServerIntegration({
            ignoreIncomingRequests: (urlPath, request) => {
              urlPaths.push(urlPath);
              return urlPath.startsWith('/health') && request instanceof Request;
            },
          }),
        ],
      });
      const server = Bun.serve({ port, fetch: () => new Response('ok') });
      try {
        expect(await (await fetch(`http://localhost:${port}/health?probe=1`)).text()).toBe('ok');
        expect(startSpanSpy).not.toHaveBeenCalled();

        expect(await (await fetch(`http://localhost:${port}/users`)).text()).toBe('ok');
        expect(startSpanSpy).toHaveBeenCalledTimes(1);
        expect(urlPaths).toEqual(['/health?probe=1', '/users']);
      } finally {
        await server.stop(true);
      }
    });

    test('creates the span and still responds when ignoreIncomingRequests throws', async () => {
      setupClient({
        integrations: [
          bunServerIntegration({
            ignoreIncomingRequests: () => {
              throw new Error('filter failed');
            },
          }),
        ],
      });
      const server = Bun.serve({ port, fetch: () => new Response('ok') });
      try {
        expect(await (await fetch(`http://localhost:${port}/users`)).text()).toBe('ok');
        expect(startSpanSpy).toHaveBeenCalledTimes(1);
        expect(captureExceptionSpy).not.toHaveBeenCalled();
      } finally {
        await server.stop(true);
      }
    });

    test('does not create spans for static assets by default', async () => {
      setupClient({ integrations: [bunServerIntegration()] });
      const server = Bun.serve({ port, fetch: () => new Response('ok') });
      try {
        expect(await (await fetch(`http://localhost:${port}/favicon.ico`)).text()).toBe('ok');
        expect(await (await fetch(`http://localhost:${port}/assets/app.js`)).text()).toBe('ok');
        expect(startSpanSpy).not.toHaveBeenCalled();

        // The filter only applies to GET.
        await (await fetch(`http://localhost:${port}/favicon.ico`, { method: 'POST', body: 'x' })).text();
        expect(startSpanSpy).toHaveBeenCalledTimes(1);
      } finally {
        await server.stop(true);
      }
    });

    test('creates spans for static assets when ignoreStaticAssets is false', async () => {
      setupClient({ integrations: [bunServerIntegration({ ignoreStaticAssets: false })] });
      const server = Bun.serve({ port, fetch: () => new Response('ok') });
      try {
        expect(await (await fetch(`http://localhost:${port}/favicon.ico`)).text()).toBe('ok');
        expect(startSpanSpy).toHaveBeenCalledTimes(1);
      } finally {
        await server.stop(true);
      }
    });

    test('does not create spans when spans is false, but still captures errors and request data', async () => {
      setupClient({ integrations: [bunServerIntegration({ spans: false })] });
      let normalizedRequest: RequestEventData | undefined;
      const error = new Error('handler failed');
      const server = Bun.serve({
        port,
        fetch: () => {
          normalizedRequest = SentryCore.getIsolationScope().getScopeData().sdkProcessingMetadata.normalizedRequest;
          throw error;
        },
      });
      try {
        // `server.fetch` returns the handler error, which `bun:test` would report as unhandled from a real request.
        await expect(server.fetch(new Request(`http://localhost:${port}/users`))).rejects.toBe(error);
        expect(startSpanSpy).not.toHaveBeenCalled();
        expect(normalizedRequest?.url).toBe(`http://localhost:${port}/users`);
        expect(captureExceptionSpy).toHaveBeenCalledWith(error, {
          mechanism: { type: 'auto.http.bun.serve', handled: false },
        });
      } finally {
        await server.stop(true);
      }
    });

    test('does not create spans when tracing is disabled', async () => {
      setupClient({ tracesSampleRate: undefined, integrations: [bunServerIntegration()] });
      const server = Bun.serve({ port, fetch: () => new Response('ok') });
      try {
        expect(await (await fetch(`http://localhost:${port}/users`)).text()).toBe('ok');
        expect(startSpanSpy).not.toHaveBeenCalled();
        expect(continueTraceSpy).toHaveBeenCalledTimes(1);
      } finally {
        await server.stop(true);
      }
    });

    test('calls onSpanCreated and onSpanEnd', async () => {
      const calls: string[] = [];
      setupClient({
        integrations: [
          bunServerIntegration({
            onSpanCreated: (span, request) => {
              expect(span).toBe(mockSpan as unknown as SentryCore.Span);
              calls.push(`created ${request.method} ${new URL(request.url).pathname}`);
            },
            onSpanEnd: (span, request, response) => {
              expect(span).toBe(mockSpan as unknown as SentryCore.Span);
              calls.push(`end ${request.method} ${response.status}`);
            },
          }),
        ],
      });
      const server = Bun.serve({
        port,
        fetch: () => {
          calls.push('handler');
          return new Response('ok', { status: 201 });
        },
      });
      try {
        expect(await (await fetch(`http://localhost:${port}/users`)).text()).toBe('ok');
        expect(calls).toEqual(['created GET /users', 'handler', 'end GET 201']);
      } finally {
        await server.stop(true);
      }
    });

    test('calls onSpanEnd when a streamed response finishes', async () => {
      const onSpanEndCalls: number[] = [];
      setupClient({
        integrations: [
          bunServerIntegration({ onSpanEnd: (_span, _request, response) => onSpanEndCalls.push(response.status) }),
        ],
      });
      let controller: ReadableStreamDefaultController<Uint8Array>;
      const source = new ReadableStream<Uint8Array>({
        start(value) {
          controller = value;
        },
      });
      const server = Bun.serve({
        port,
        fetch: () => new Response(source, { headers: { 'content-type': 'text/event-stream' } }),
      });
      try {
        const response = await server.fetch(new Request(`http://localhost:${port}/events`));
        controller!.enqueue(new TextEncoder().encode('data: one\n\n'));
        expect(onSpanEndCalls).toEqual([]);

        controller!.close();
        expect(await response.text()).toBe('data: one\n\n');
        expect(onSpanEndCalls).toEqual([200]);
      } finally {
        await server.stop(true);
      }
    });

    test.each(['onSpanCreated', 'onSpanEnd'] as const)(
      'still responds and ends the span when %s throws',
      async hook => {
        setupClient({
          integrations: [
            bunServerIntegration({
              [hook]: () => {
                throw new Error(`${hook} failed`);
              },
            }),
          ],
        });
        const server = Bun.serve({ port, fetch: () => new Response('ok') });
        try {
          expect(await (await fetch(`http://localhost:${port}/users`)).text()).toBe('ok');
          expect(endSpanSpy).toHaveBeenCalledTimes(1);
          expect(captureExceptionSpy).not.toHaveBeenCalled();
        } finally {
          await server.stop(true);
        }
      },
    );

    test.each(['OPTIONS', 'HEAD'])('captures errors thrown for %s requests', async method => {
      const error = new Error(`${method} failed`);
      const server = Bun.serve({
        port,
        fetch: () => {
          throw error;
        },
      });
      try {
        await expect(server.fetch(new Request(`http://localhost:${port}/`, { method }))).rejects.toBe(error);
        expect(startSpanSpy).not.toHaveBeenCalled();
        expect(captureExceptionSpy).toHaveBeenCalledWith(error, {
          mechanism: { type: 'auto.http.bun.serve', handled: false },
        });
      } finally {
        await server.stop(true);
      }
    });
  });

  describe('sessions', () => {
    type SessionCounts = Omit<AggregationCounts, 'started'>;

    function setupSessionClient(options?: BunOptions): {
      client: SentryCore.Client;
      sessions: SessionCounts[];
      firstSession: Promise<void>;
    } {
      const sessions: SessionCounts[] = [];
      let resolveFirstSession: () => void;
      const firstSession = new Promise<void>(resolve => (resolveFirstSession = resolve));
      setupClient({
        release: '1.0.0',
        integrations: [bunServerIntegration()],
        ...options,
        transport: () =>
          SentryCore.createTransport({ recordDroppedEvent: () => undefined }, request => {
            const envelope = SentryCore.parseEnvelope(request.body) as Envelope;
            SentryCore.forEachEnvelopeItem(envelope, (item, type) => {
              if (type === 'sessions') {
                for (const { started: _started, ...counts } of (item[1] as { aggregates: AggregationCounts[] })
                  .aggregates) {
                  sessions.push(counts);
                }
                resolveFirstSession();
              }
            });
            return SentryCore.resolvedSyncPromise({});
          }),
      });
      return { client: SentryCore.getClient()!, sessions, firstSession };
    }

    test('records an exited session for a successful request', async () => {
      const { client, sessions } = setupSessionClient();
      const server = Bun.serve({ port, fetch: () => new Response('ok') });
      try {
        await (await fetch(`http://localhost:${port}/ok`)).text();
      } finally {
        await server.stop(true);
      }
      await client.flush();

      expect(sessions).toEqual([{ exited: 1, errored: 0, crashed: 0 }]);
    });

    test('records an errored session for a handled exception', async () => {
      const { client, sessions } = setupSessionClient();
      const server = Bun.serve({
        port,
        fetch: () => {
          SentryCore.captureException(new Error('handled'));
          return new Response('ok');
        },
      });
      try {
        await (await fetch(`http://localhost:${port}/handled`)).text();
      } finally {
        await server.stop(true);
      }
      await client.flush();

      expect(sessions).toEqual([{ exited: 0, errored: 1, crashed: 0 }]);
    });

    test('records a crashed session when the handler throws', async () => {
      const { client, sessions } = setupSessionClient();
      const error = new Error('unhandled');
      const server = Bun.serve({
        port,
        fetch: () => {
          throw error;
        },
      });
      try {
        await expect(server.fetch(new Request(`http://localhost:${port}/throws`))).rejects.toBe(error);
      } finally {
        await server.stop(true);
      }
      await client.flush();

      expect(sessions).toEqual([{ exited: 0, errored: 0, crashed: 1 }]);
    });

    test.each([
      ['when tracing is enabled', {}],
      ['when tracing is disabled', { tracesSampleRate: undefined }],
    ] as const)('records a crashed session when a streamed response source fails %s', async (_label, options) => {
      const { client, sessions } = setupSessionClient(options);
      let controller: ReadableStreamDefaultController<Uint8Array>;
      const source = new ReadableStream<Uint8Array>({
        start(value) {
          controller = value;
        },
      });
      const server = Bun.serve({
        port,
        fetch: () => new Response(source, { headers: { 'content-type': 'text/event-stream' } }),
      });
      try {
        const response = await server.fetch(new Request(`http://localhost:${port}/events`));
        const error = new Error('stream interrupted');
        const text = response.text();
        controller!.error(error);
        await expect(text).rejects.toBe(error);
      } finally {
        await server.stop(true);
      }
      await client.flush();

      expect(sessions).toEqual([{ exited: 0, errored: 0, crashed: 1 }]);
    });

    test('records sessions for OPTIONS and HEAD requests', async () => {
      const { client, sessions } = setupSessionClient();
      const server = Bun.serve({ port, fetch: () => new Response('ok') });
      try {
        await (await fetch(`http://localhost:${port}/cors`, { method: 'OPTIONS' })).text();
        await (await fetch(`http://localhost:${port}/cors`, { method: 'HEAD' })).text();
      } finally {
        await server.stop(true);
      }
      await client.flush();

      expect(sessions).toEqual([{ exited: 2, errored: 0, crashed: 0 }]);
    });

    test('records sessions for requests without a span', async () => {
      const { client, sessions } = setupSessionClient({
        integrations: [bunServerIntegration({ ignoreIncomingRequests: urlPath => urlPath === '/health' })],
      });
      const server = Bun.serve({ port, fetch: () => new Response('ok') });
      try {
        await (await fetch(`http://localhost:${port}/health`)).text();
        await (await fetch(`http://localhost:${port}/favicon.ico`)).text();
      } finally {
        await server.stop(true);
      }
      await client.flush();

      expect(startSpanSpy).not.toHaveBeenCalled();
      expect(sessions).toEqual([{ exited: 2, errored: 0, crashed: 0 }]);
    });

    test('does not record sessions when sessions is false', async () => {
      const { client, sessions } = setupSessionClient({ integrations: [bunServerIntegration({ sessions: false })] });
      const server = Bun.serve({ port, fetch: () => new Response('ok') });
      try {
        await (await fetch(`http://localhost:${port}/ok`)).text();
      } finally {
        await server.stop(true);
      }
      await client.flush();

      expect(sessions).toEqual([]);
    });

    test('sends the session aggregate after sessionFlushingDelayMS', async () => {
      const { sessions, firstSession } = setupSessionClient({
        integrations: [bunServerIntegration({ sessionFlushingDelayMS: 50 })],
      });
      const server = Bun.serve({ port, fetch: () => new Response('ok') });
      try {
        await (await fetch(`http://localhost:${port}/ok`)).text();
      } finally {
        await server.stop(true);
      }

      // No flush here. The timeout only bounds a failure. With the default 60s delay, no session
      // arrives within it.
      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      const timedOut = new Promise<'timed out'>(resolve => {
        timeoutId = setTimeout(() => resolve('timed out'), 2_000);
      });
      const result = await Promise.race([firstSession.then(() => 'sent' as const), timedOut]);
      clearTimeout(timeoutId);

      expect(result).toBe('sent');
      expect(sessions).toEqual([{ exited: 1, errored: 0, crashed: 0 }]);
    });

    test.each([
      ['when tracing is enabled', {}],
      ['when tracing is disabled', { tracesSampleRate: undefined }],
    ] as const)('records a streamed response session when the stream finishes %s', async (_label, options) => {
      const { client, sessions } = setupSessionClient(options);
      let controller: ReadableStreamDefaultController<Uint8Array>;
      const source = new ReadableStream<Uint8Array>({
        start(value) {
          controller = value;
        },
      });
      const server = Bun.serve({
        port,
        fetch: () => new Response(source, { headers: { 'content-type': 'text/event-stream' } }),
      });
      try {
        const response = await server.fetch(new Request(`http://localhost:${port}/events`));
        controller!.enqueue(new TextEncoder().encode('chunk\n'));
        await client.flush();
        expect(sessions).toEqual([]);

        controller!.close();
        expect(await response.text()).toBe('chunk\n');
      } finally {
        await server.stop(true);
      }
      await client.flush();

      expect(sessions).toEqual([{ exited: 1, errored: 0, crashed: 0 }]);
    });
  });
});
