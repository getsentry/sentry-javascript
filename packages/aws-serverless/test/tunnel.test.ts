import * as SentryCoreServer from '@sentry/core/server';
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { getTunnelPath, serveTunnelIntegration } from '../src';
import { init } from '../src/init';
import { handleStreamingTunnelEvent, handleTunnelEvent } from '../src/tunnel';

vi.mock('@sentry/core/server', async importOriginal => {
  const actual = await importOriginal<typeof SentryCoreServer>();

  return { ...actual, pickForwardedHeaders: vi.fn(actual.pickForwardedHeaders) };
});

const DSN = 'https://public@example.com/1';

function makeTunnelEvent(): Record<string, unknown> {
  return {
    version: '2.0',
    rawPath: getTunnelPath(DSN),
    rawQueryString: '',
    headers: { 'content-type': 'application/x-sentry-envelope' },
    requestContext: { http: { method: 'POST' } },
    body: `${JSON.stringify({ dsn: DSN })}\n{"type":"event"}\n{}`,
    isBase64Encoded: false,
  };
}

function mockBrokenSentryAnswer(): void {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(
      new ReadableStream({
        pull(controller) {
          controller.error(new Error('connection to Sentry dropped'));
        },
      }),
    ),
  );
}

function mockFailingTunnel(): void {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
  vi.mocked(SentryCoreServer.pickForwardedHeaders).mockImplementationOnce(() => {
    throw new Error('tunnel bug');
  });
}

describe('Lambda tunnel status codes', () => {
  beforeAll(() => {
    init({ dsn: DSN, integrations: [serveTunnelIntegration()] });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('handleTunnelEvent', () => {
    test("answers 502 when Sentry's answer breaks off", async () => {
      mockBrokenSentryAnswer();

      expect(await handleTunnelEvent(makeTunnelEvent())).toEqual({ statusCode: 502, body: '', isBase64Encoded: false });
    });

    test('answers 500 when the tunnel fails after claiming the request', async () => {
      mockFailingTunnel();

      expect(await handleTunnelEvent(makeTunnelEvent())).toEqual({ statusCode: 500, body: '', isBase64Encoded: false });
    });
  });

  describe('handleStreamingTunnelEvent', () => {
    const from = vi.fn((_stream: unknown, _metadata: { statusCode: number }) => ({ end: vi.fn() }));

    beforeAll(() => {
      vi.stubGlobal('awslambda', { HttpResponseStream: { from } });

      return () => vi.unstubAllGlobals();
    });

    afterEach(() => {
      from.mockClear();
    });

    test("answers 502 when Sentry's answer breaks off", async () => {
      mockBrokenSentryAnswer();

      await handleStreamingTunnelEvent(makeTunnelEvent(), {});

      expect(from).toHaveBeenCalledOnce();
      expect(from).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ statusCode: 502 }));
    });

    test('answers 500 when the tunnel fails after claiming the request', async () => {
      mockFailingTunnel();

      await handleStreamingTunnelEvent(makeTunnelEvent(), {});

      expect(from).toHaveBeenCalledOnce();
      expect(from).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ statusCode: 500 }));
    });
  });
});
