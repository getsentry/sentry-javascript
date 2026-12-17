import type { EventEnvelope, EventItem } from '@sentry/core';
import {
  addItemToEnvelope,
  createAttachmentEnvelopeItem,
  createEnvelope,
  createTransport,
  serializeEnvelope,
} from '@sentry/core';
import { EventEmitter } from 'node:events';
import * as http from 'http';
import type { ClientRequest } from 'node:http';
import * as nodeHttp from 'node:http';
import { Writable } from 'node:stream';
import { afterEach, describe, expect, it, type Mock, vi } from 'vitest';
import * as zlib from 'zlib';
import * as httpProxyAgent from '../../src/proxy';
import { makeNodeTransport } from '../../src/transports';
import type { NodeTransportOptions } from '../../src/transports';
import type { HTTPModule, HTTPModuleRequestIncomingMessage } from '../../src/transports/http-module';

vi.mock('@sentry/core', async () => {
  const actualCore = await vi.importActual('@sentry/core');
  return {
    ...actualCore,
    createTransport: vi.fn().mockImplementation(actualCore.createTransport),
  };
});

vi.mock('node:http', async () => {
  const original = await vi.importActual('node:http');
  return {
    ...original,
    request: original.request,
  };
});

const SUCCESS = 200;
const RATE_LIMIT = 429;
const INVALID = 400;
const FAILED = 500;

interface TestServerOptions {
  statusCode: number;
  responseHeaders?: Record<string, string | string[] | undefined>;
}

let testServer: http.Server | undefined;

function setupTestServer(
  options: TestServerOptions,
  requestInspector?: (req: http.IncomingMessage, body: string, raw: Uint8Array) => void,
) {
  testServer = http.createServer((req, res) => {
    const chunks: Buffer[] = [];

    const encoding = req.headers['content-encoding'];
    const stream: NodeJS.ReadableStream =
      encoding === 'gzip'
        ? req.pipe(zlib.createGunzip())
        : encoding === 'zstd'
          ? req.pipe(createZstdDecompress())
          : req;

    stream.on('data', data => {
      chunks.push(data);
    });

    // Answer once the body is read, so ending the socket doesn't cut off a large one.
    stream.on('end', () => {
      requestInspector?.(req, chunks.join(), Buffer.concat(chunks));

      res.writeHead(options.statusCode, options.responseHeaders);
      res.end();

      // also terminate socket because keepalive hangs connection a bit
      // eslint-disable-next-line typescript/no-deprecated
      res.connection?.end();
    });
  });

  testServer.listen(18101);

  return new Promise(resolve => {
    testServer?.on('listening', resolve);
  });
}

const TEST_SERVER_URL = 'http://localhost:18101';

const EVENT_ENVELOPE = createEnvelope<EventEnvelope>({ event_id: 'aa3ff046696b4bc6b609ce6d28fde9e2', sent_at: '123' }, [
  [{ type: 'event' }, { event_id: 'aa3ff046696b4bc6b609ce6d28fde9e2' }] as EventItem,
]);

const SERIALIZED_EVENT_ENVELOPE = serializeEnvelope(EVENT_ENVELOPE);

const MEDIUM_EVENT_ENVELOPE = createEnvelope<EventEnvelope>(
  { event_id: 'aa3ff046696b4bc6b609ce6d28fde9e2', sent_at: '123' },
  [[{ type: 'event' }, { event_id: 'aa3ff046696b4bc6b609ce6d28fde9e2', message: 'x'.repeat(2000) }] as EventItem],
);
const SERIALIZED_MEDIUM_EVENT_ENVELOPE = serializeEnvelope(MEDIUM_EVENT_ENVELOPE);

// Node.js has zstd from 22.15 and 23.8 on, and the transport falls back to gzip before that.
const zstd = zlib as { createZstdCompress?: unknown; createZstdDecompress?: () => NodeJS.ReadWriteStream };
const createZstdDecompress = (): NodeJS.ReadWriteStream => zstd.createZstdDecompress!();
const DEFAULT_ENCODING = zstd.createZstdCompress ? 'zstd' : 'gzip';

const ATTACHMENT_ITEM = createAttachmentEnvelopeItem({ filename: 'empty-file.bin', data: new Uint8Array(50_000) });
const EVENT_ATTACHMENT_ENVELOPE = addItemToEnvelope(EVENT_ENVELOPE, ATTACHMENT_ITEM);
const SERIALIZED_EVENT_ATTACHMENT_ENVELOPE = serializeEnvelope(EVENT_ATTACHMENT_ENVELOPE) as Uint8Array;

const defaultOptions = {
  url: TEST_SERVER_URL,
  recordDroppedEvent: () => undefined,
};

interface MockHttpRequestBehavior {
  reusedSocket?: boolean;
  errorCode?: string;
  statusCode?: number;
}

function createMockHttpModule(behaviors: MockHttpRequestBehavior[]): {
  httpModule: HTTPModule;
  getRequestCount: () => number;
} {
  let requestCount = 0;

  return {
    getRequestCount: () => requestCount,
    httpModule: {
      request(_options, callback) {
        const behavior = behaviors[requestCount] ?? {};
        requestCount += 1;

        const req = new Writable({
          write(_chunk, _encoding, cb) {
            cb();
          },
        });
        Object.defineProperty(req, 'reusedSocket', { value: behavior.reusedSocket ?? false });

        queueMicrotask(() => {
          if (behavior.errorCode) {
            req.emit('error', Object.assign(new Error(behavior.errorCode), { code: behavior.errorCode }));
            return;
          }

          const res = new EventEmitter() as EventEmitter & HTTPModuleRequestIncomingMessage;
          res.headers = {};
          res.statusCode = behavior.statusCode ?? SUCCESS;
          res.setEncoding = () => undefined;
          callback?.(res);
          res.emit('end');
        });

        return req as unknown as ClientRequest;
      },
    },
  };
}

// empty function to keep test output clean
const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

afterEach(
  () =>
    new Promise<void>(done => {
      vi.clearAllMocks();

      if (testServer?.listening) {
        testServer.close(() => done());
      } else {
        done();
      }
    }),
);

describe('makeNewHttpTransport()', () => {
  describe('.send()', () => {
    it('should correctly send envelope to server', async () => {
      await setupTestServer({ statusCode: SUCCESS }, (req, body) => {
        expect(req.method).toBe('POST');
        expect(body).toBe(SERIALIZED_EVENT_ENVELOPE);
      });

      const transport = makeNodeTransport(defaultOptions);
      await transport.send(EVENT_ENVELOPE);
    });

    it('uses keepAlive by default', async () => {
      await setupTestServer({ statusCode: SUCCESS }, req => {
        expect(req.headers).toEqual(
          expect.objectContaining({
            // node http module lower-cases incoming headers
            connection: 'keep-alive',
          }),
        );
      });

      const transport = makeNodeTransport(defaultOptions);
      await transport.send(EVENT_ENVELOPE);
    });

    it('allows disabling keepAlive', () => {
      const AgentSpy = vi.spyOn(nodeHttp, 'Agent');

      try {
        makeNodeTransport({ keepAlive: false, ...defaultOptions });

        expect(AgentSpy).toHaveBeenCalledWith(
          expect.objectContaining({ keepAlive: false, maxSockets: 30, timeout: 2000 }),
        );
      } finally {
        AgentSpy.mockRestore();
      }
    });

    it('retries once when a reused keepAlive socket resets with ECONNRESET', async () => {
      const { httpModule, getRequestCount } = createMockHttpModule([
        { reusedSocket: true, errorCode: 'ECONNRESET' },
        { statusCode: SUCCESS },
      ]);

      const transport = makeNodeTransport({ ...defaultOptions, httpModule });

      await expect(transport.send(EVENT_ENVELOPE)).resolves.toEqual({
        statusCode: SUCCESS,
        headers: {
          'retry-after': null,
          'x-sentry-rate-limits': null,
        },
      });
      expect(getRequestCount()).toBe(2);
    });

    it('rejects if the retry also fails with ECONNRESET', async () => {
      const { httpModule, getRequestCount } = createMockHttpModule([
        { reusedSocket: true, errorCode: 'ECONNRESET' },
        { reusedSocket: true, errorCode: 'ECONNRESET' },
      ]);

      const transport = makeNodeTransport({ ...defaultOptions, httpModule });

      await expect(transport.send(EVENT_ENVELOPE)).rejects.toHaveProperty('code', 'ECONNRESET');
      expect(getRequestCount()).toBe(2);
    });

    it('does not retry ECONNRESET when the socket was not reused', async () => {
      const { httpModule, getRequestCount } = createMockHttpModule([{ reusedSocket: false, errorCode: 'ECONNRESET' }]);

      const transport = makeNodeTransport({ ...defaultOptions, httpModule });

      await expect(transport.send(EVENT_ENVELOPE)).rejects.toHaveProperty('code', 'ECONNRESET');
      expect(getRequestCount()).toBe(1);
    });

    it('does not retry a reused socket on a non-ECONNRESET error', async () => {
      const { httpModule, getRequestCount } = createMockHttpModule([{ reusedSocket: true, errorCode: 'ECONNREFUSED' }]);

      const transport = makeNodeTransport({ ...defaultOptions, httpModule });

      await expect(transport.send(EVENT_ENVELOPE)).rejects.toHaveProperty('code', 'ECONNREFUSED');
      expect(getRequestCount()).toBe(1);
    });

    it('should correctly send user-provided headers to server', async () => {
      await setupTestServer({ statusCode: SUCCESS }, req => {
        expect(req.headers).toEqual(
          expect.objectContaining({
            // node http module lower-cases incoming headers
            'x-some-custom-header-1': 'value1',
            'x-some-custom-header-2': 'value2',
          }),
        );
      });

      const transport = makeNodeTransport({
        ...defaultOptions,
        headers: {
          'X-Some-Custom-Header-1': 'value1',
          'X-Some-Custom-Header-2': 'value2',
        },
      });

      await transport.send(EVENT_ENVELOPE);
    });

    it.each([RATE_LIMIT, INVALID, FAILED])(
      'should resolve on bad server response (status %i)',
      async serverStatusCode => {
        await setupTestServer({ statusCode: serverStatusCode });

        const transport = makeNodeTransport(defaultOptions);

        await expect(transport.send(EVENT_ENVELOPE)).resolves.toEqual(
          expect.objectContaining({ statusCode: serverStatusCode }),
        );
      },
    );

    it('should resolve when server responds with rate limit header and status code 200', async () => {
      await setupTestServer({
        statusCode: SUCCESS,
        responseHeaders: {
          'Retry-After': '2700',
          'X-Sentry-Rate-Limits': '60::organization, 2700::organization',
        },
      });

      const transport = makeNodeTransport(defaultOptions);
      await expect(transport.send(EVENT_ENVELOPE)).resolves.toEqual({
        statusCode: SUCCESS,
        headers: {
          'retry-after': '2700',
          'x-sentry-rate-limits': '60::organization, 2700::organization',
        },
      });
    });
  });

  describe('compression', () => {
    async function send(
      options: Partial<NodeTransportOptions>,
      envelope: EventEnvelope,
    ): Promise<{ encoding: string | undefined; body: Buffer }> {
      let received: { encoding: string | undefined; body: Buffer } | undefined;
      await setupTestServer({ statusCode: SUCCESS }, (req, _, body) => {
        received = { encoding: req.headers['content-encoding'], body: Buffer.from(body) };
      });

      await makeNodeTransport({ ...defaultOptions, ...options }).send(envelope);
      await vi.waitFor(() => expect(received).toBeDefined());
      await new Promise(resolve => testServer!.close(resolve));

      return received!;
    }

    it('does not compress envelopes of 1KB or less', async () => {
      const { encoding, body } = await send({}, EVENT_ENVELOPE);

      expect(encoding).toBeUndefined();
      expect(body.toString()).toBe(SERIALIZED_EVENT_ENVELOPE);
    });

    it('compresses envelopes larger than 1KB with zstd, or with gzip on Node.js versions without zstd', async () => {
      const { encoding, body } = await send({}, MEDIUM_EVENT_ENVELOPE);

      expect(encoding).toBe(DEFAULT_ENCODING);
      expect(body.toString()).toBe(SERIALIZED_MEDIUM_EVENT_ENVELOPE);
    });

    it('compresses binary envelopes', async () => {
      const { encoding, body } = await send({}, EVENT_ATTACHMENT_ENVELOPE);

      expect(encoding).toBe(DEFAULT_ENCODING);
      expect(new Uint8Array(body)).toEqual(SERIALIZED_EVENT_ATTACHMENT_ENVELOPE);
    });

    it('uses gzip when `compression` is gzip', async () => {
      expect((await send({ compression: 'gzip' }, MEDIUM_EVENT_ENVELOPE)).encoding).toBe('gzip');
    });

    it('does not compress when `compression` is false', async () => {
      expect((await send({ compression: false }, EVENT_ATTACHMENT_ENVELOPE)).encoding).toBeUndefined();
    });

    it('gzips only envelopes larger than 32KB when a tunnel is set', async () => {
      expect((await send({ tunnel: TEST_SERVER_URL }, MEDIUM_EVENT_ENVELOPE)).encoding).toBeUndefined();
      expect((await send({ tunnel: TEST_SERVER_URL }, EVENT_ATTACHMENT_ENVELOPE)).encoding).toBe('gzip');
    });

    it('uses `compression` when a tunnel is set', async () => {
      const { encoding } = await send({ tunnel: TEST_SERVER_URL, compression: 'zstd' }, MEDIUM_EVENT_ENVELOPE);

      expect(encoding).toBe(DEFAULT_ENCODING);
    });
  });

  describe('proxy', () => {
    const proxyAgentSpy = vi
      .spyOn(httpProxyAgent, 'HttpsProxyAgent')
      // @ts-expect-error using http agent as https proxy agent
      .mockImplementation(function () {
        return new http.Agent({ keepAlive: false, maxSockets: 30, timeout: 2000 });
      });

    it('can be configured through option', () => {
      makeNodeTransport({
        ...defaultOptions,
        url: 'http://9e9fd4523d784609a5fc0ebb1080592f@sentry.io:8989/mysubpath/50622',
        proxy: 'http://example.com',
      });

      expect(proxyAgentSpy).toHaveBeenCalledTimes(1);
      expect(proxyAgentSpy).toHaveBeenCalledWith('http://example.com');
    });

    it('can be configured through env variables option', () => {
      process.env.http_proxy = 'http://example.com';
      makeNodeTransport({
        ...defaultOptions,
        url: 'http://9e9fd4523d784609a5fc0ebb1080592f@sentry.io:8989/mysubpath/50622',
      });

      expect(proxyAgentSpy).toHaveBeenCalledTimes(1);
      expect(proxyAgentSpy).toHaveBeenCalledWith('http://example.com');
      delete process.env.http_proxy;
    });

    it('client options have priority over env variables', () => {
      process.env.http_proxy = 'http://foo.com';
      makeNodeTransport({
        ...defaultOptions,
        url: 'http://9e9fd4523d784609a5fc0ebb1080592f@sentry.io:8989/mysubpath/50622',
        proxy: 'http://bar.com',
      });

      expect(proxyAgentSpy).toHaveBeenCalledTimes(1);
      expect(proxyAgentSpy).toHaveBeenCalledWith('http://bar.com');
      delete process.env.http_proxy;
    });

    it('proxy: false ignores proxy env variables', () => {
      process.env.http_proxy = 'http://example.com';
      makeNodeTransport({
        ...defaultOptions,
        url: 'http://9e9fd4523d784609a5fc0ebb1080592f@sentry.io:8989/mysubpath/50622',
        proxy: false,
      });

      expect(proxyAgentSpy).not.toHaveBeenCalled();
      delete process.env.http_proxy;
    });

    it('no_proxy allows for skipping specific hosts', () => {
      process.env.no_proxy = 'sentry.io';
      makeNodeTransport({
        ...defaultOptions,
        url: 'http://9e9fd4523d784609a5fc0ebb1080592f@sentry.io:8989/mysubpath/50622',
        proxy: 'http://example.com',
      });

      expect(proxyAgentSpy).not.toHaveBeenCalled();

      delete process.env.no_proxy;
    });

    it('no_proxy works with a port', () => {
      process.env.http_proxy = 'http://example.com:8080';
      process.env.no_proxy = 'sentry.io:8989';

      makeNodeTransport({
        ...defaultOptions,
        url: 'http://9e9fd4523d784609a5fc0ebb1080592f@sentry.io:8989/mysubpath/50622',
      });

      expect(proxyAgentSpy).not.toHaveBeenCalled();

      delete process.env.no_proxy;
      delete process.env.http_proxy;
    });

    it('no_proxy works with multiple comma-separated hosts', () => {
      process.env.http_proxy = 'http://example.com:8080';
      process.env.no_proxy = 'example.com,sentry.io,wat.com:1337';

      makeNodeTransport({
        ...defaultOptions,
        url: 'http://9e9fd4523d784609a5fc0ebb1080592f@sentry.io:8989/mysubpath/50622',
      });

      expect(proxyAgentSpy).not.toHaveBeenCalled();

      delete process.env.no_proxy;
      delete process.env.http_proxy;
    });
  });

  describe('should register TransportRequestExecutor that returns the correct object from server response', () => {
    it('rate limit', async () => {
      await setupTestServer({
        statusCode: RATE_LIMIT,
        responseHeaders: {},
      });

      makeNodeTransport(defaultOptions);
      const registeredRequestExecutor = (createTransport as Mock).mock.calls[0]?.[1];

      const executorResult = registeredRequestExecutor({
        body: serializeEnvelope(EVENT_ENVELOPE),
        category: 'error',
      });

      await expect(executorResult).resolves.toEqual(
        expect.objectContaining({
          statusCode: RATE_LIMIT,
        }),
      );
    });

    it('OK', async () => {
      await setupTestServer({
        statusCode: SUCCESS,
      });

      makeNodeTransport(defaultOptions);
      const registeredRequestExecutor = (createTransport as Mock).mock.calls[0]?.[1];

      const executorResult = registeredRequestExecutor({
        body: serializeEnvelope(EVENT_ENVELOPE),
        category: 'error',
      });

      await expect(executorResult).resolves.toEqual(
        expect.objectContaining({
          statusCode: SUCCESS,
          headers: {
            'retry-after': null,
            'x-sentry-rate-limits': null,
          },
        }),
      );
    });

    it('OK with rate-limit headers', async () => {
      await setupTestServer({
        statusCode: SUCCESS,
        responseHeaders: {
          'Retry-After': '2700',
          'X-Sentry-Rate-Limits': '60::organization, 2700::organization',
        },
      });

      makeNodeTransport(defaultOptions);
      const registeredRequestExecutor = (createTransport as Mock).mock.calls[0]?.[1];

      const executorResult = registeredRequestExecutor({
        body: serializeEnvelope(EVENT_ENVELOPE),
        category: 'error',
      });

      await expect(executorResult).resolves.toEqual(
        expect.objectContaining({
          statusCode: SUCCESS,
          headers: {
            'retry-after': '2700',
            'x-sentry-rate-limits': '60::organization, 2700::organization',
          },
        }),
      );
    });

    it('NOK with rate-limit headers', async () => {
      await setupTestServer({
        statusCode: RATE_LIMIT,
        responseHeaders: {
          'Retry-After': '2700',
          'X-Sentry-Rate-Limits': '60::organization, 2700::organization',
        },
      });

      makeNodeTransport(defaultOptions);
      const registeredRequestExecutor = (createTransport as Mock).mock.calls[0]?.[1];

      const executorResult = registeredRequestExecutor({
        body: serializeEnvelope(EVENT_ENVELOPE),
        category: 'error',
      });

      await expect(executorResult).resolves.toEqual(
        expect.objectContaining({
          statusCode: RATE_LIMIT,
          headers: {
            'retry-after': '2700',
            'x-sentry-rate-limits': '60::organization, 2700::organization',
          },
        }),
      );
    });
  });

  it('should create a noop transport if an invalid url is passed', async () => {
    const requestSpy = vi.spyOn(http, 'request');
    const transport = makeNodeTransport({ ...defaultOptions, url: 'foo' });
    await transport.send(EVENT_ENVELOPE);
    expect(requestSpy).not.toHaveBeenCalled();
  });

  it('should warn if an invalid url is passed', async () => {
    const transport = makeNodeTransport({ ...defaultOptions, url: 'invalid url' });
    await transport.send(EVENT_ENVELOPE);
    expect(consoleWarnSpy).toHaveBeenCalledWith(
      '[@sentry/node]: Invalid dsn or tunnel option, will not send any events. The tunnel option must be a full URL when used.',
    );
  });
});
