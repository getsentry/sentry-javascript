import {
  HTTP_REQUEST_METHOD,
  SENTRY_KIND,
  SENTRY_OP,
  SERVER_ADDRESS,
  SERVER_PORT,
  URL_FRAGMENT,
  URL_DOMAIN,
  URL_FULL,
  URL_PATH,
  URL_QUERY,
  URL_SCHEME,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { SPAN_STATUS_ERROR } from '@sentry/core';
import { channel } from 'node:diagnostics_channel';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import type { UndiciRequest } from '../../src/integrations/node-fetch/types';

const { span, startInactiveSpan, getClient } = vi.hoisted(() => ({
  span: {},
  startInactiveSpan: vi.fn(),
  getClient: vi.fn(),
}));

vi.mock('@sentry/core', async () => {
  const actual = (await vi.importActual('@sentry/core')) as Record<string, unknown>;
  return {
    ...actual,
    getClient,
    startInactiveSpan: startInactiveSpan.mockReturnValue(span),
  };
});

vi.mock('../../src/utils/outgoingFetchRequest', () => ({
  addFetchRequestBreadcrumb: vi.fn(),
  addTracePropagationHeadersToFetchRequest: vi.fn(),
}));

describe('instrumentUndici', () => {
  beforeAll(async () => {
    const { instrumentUndici } = await import('../../src/integrations/node-fetch/undici-instrumentation');
    instrumentUndici({ spans: true });
  });

  beforeEach(() => {
    startInactiveSpan.mockClear();
    getClient.mockReturnValue(undefined);
  });

  it.each(['QUERY', 'query'])('normalizes %s as QUERY in client span metadata', method => {
    const request = {
      method,
      origin: 'https://api.example.com',
      path: '/resources?limit=10',
      headers: [],
    } as unknown as UndiciRequest;

    channel('undici:request:create').publish({ request });

    expect(startInactiveSpan).toHaveBeenCalledWith({
      name: 'QUERY https://api.example.com/resources',
      attributes: {
        [SENTRY_KIND]: 'client',
        [SENTRY_OP]: 'http.client',
        [HTTP_REQUEST_METHOD]: 'QUERY',
        'http.request.method_original': method,
        [URL_FULL]: 'https://api.example.com/resources?limit=10',
        [URL_DOMAIN]: 'api.example.com',
        [URL_PATH]: '/resources',
        [URL_QUERY]: 'limit=10',
        [URL_FRAGMENT]: undefined,
        [URL_SCHEME]: 'https',
        [SENTRY_ORIGIN]: 'auto.http.node_fetch',
        [SERVER_ADDRESS]: 'api.example.com',
        [SERVER_PORT]: 443,
      },
      onlyIfParent: true,
    });
  });

  it.each([true, false])('falls back to `HTTP` for an unknown method (span streaming: %s)', streaming => {
    getClient.mockReturnValue(
      streaming
        ? {
            getOptions: () => ({ traceLifecycle: 'stream' }),
            getDsn: () => undefined,
            getIntegrationByName: () => undefined,
          }
        : undefined,
    );

    const request = {
      method: 'FROBNICATE',
      origin: 'https://api.example.com',
      path: '/resources',
      headers: [],
    } as unknown as UndiciRequest;

    channel('undici:request:create').publish({ request });

    expect(startInactiveSpan).toHaveBeenCalledWith(expect.objectContaining({ name: 'HTTP' }));
  });

  it('filters credentials out of the span name', () => {
    const request = {
      method: 'GET',
      origin: 'https://user:secret@api.example.com',
      path: '/resources?limit=10',
      headers: [],
    } as unknown as UndiciRequest;

    channel('undici:request:create').publish({ request });

    expect(startInactiveSpan).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'GET https://[filtered]:[filtered]@api.example.com/resources' }),
    );
  });

  it('drops the URL path but keeps the domain with span streaming enabled', () => {
    getClient.mockReturnValue({
      getOptions: () => ({ traceLifecycle: 'stream' }),
      getDsn: () => undefined,
      getIntegrationByName: () => undefined,
    });

    const request = {
      method: 'QUERY',
      origin: 'https://api.example.com',
      path: '/resources?limit=10',
      headers: [],
    } as unknown as UndiciRequest;

    channel('undici:request:create').publish({ request });

    expect(startInactiveSpan).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'QUERY api.example.com', onlyIfParent: false }),
    );
  });

  describe('request errors', () => {
    function startRequest(): { request: UndiciRequest; testSpan: { setStatus: Mock; setAttributes: Mock; end: Mock } } {
      const testSpan = { setStatus: vi.fn(), setAttributes: vi.fn(), end: vi.fn() };
      startInactiveSpan.mockReturnValueOnce(testSpan);
      const request = {
        method: 'GET',
        origin: 'https://api.example.com',
        path: '/stream',
        headers: [],
      } as unknown as UndiciRequest;
      channel('undici:request:create').publish({ request });
      channel('undici:request:headers').publish({
        request,
        response: { statusCode: 200, statusText: 'OK', headers: [] },
      });
      return { request, testSpan };
    }

    it.each([
      ['an AbortError', () => Object.assign(new Error('aborted'), { name: 'AbortError' })],
      ['a DOMException named AbortError', () => new DOMException('This operation was aborted', 'AbortError')],
      [
        'a DOMException with only the ABORT_ERR code',
        () => Object.defineProperty(new DOMException('aborted', 'Other'), 'code', { value: DOMException.ABORT_ERR }),
      ],
    ])('ends the span without an error status when the request is aborted (%s)', (_name, makeError) => {
      const { request, testSpan } = startRequest();

      channel('undici:request:error').publish({ request, error: makeError() });

      expect(testSpan.setStatus).not.toHaveBeenCalledWith(expect.objectContaining({ code: SPAN_STATUS_ERROR }));
      expect(testSpan.end).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['a TypeError', () => new TypeError('fetch failed')],
      ['ECONNRESET', () => Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })],
    ])('still sets an error status for a non-abort error (%s)', (_name, makeError) => {
      const { request, testSpan } = startRequest();

      channel('undici:request:error').publish({ request, error: makeError() });

      expect(testSpan.setStatus).toHaveBeenCalledWith({ code: SPAN_STATUS_ERROR, message: expect.any(String) });
      expect(testSpan.end).toHaveBeenCalledTimes(1);
    });
  });
});
