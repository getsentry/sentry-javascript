// Note: These tests run the handler in Node.js, which has some differences to the cloudflare workers runtime.
// Although this is not ideal, this is the best we can do until we have a better way to test cloudflare workers.

import { getDefaultIsolationScope, setTag } from '@sentry/core';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { CloudflareOptions } from '../src/client';
import { sentryPagesPlugin } from '../src/pages-plugin';

const MOCK_OPTIONS: CloudflareOptions = {
  dsn: 'https://public@dsn.ingest.sentry.io/1337',
};

describe('sentryPagesPlugin', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('calls handler function if a function is provided', async () => {
    const mockOptionsHandler = vi.fn().mockReturnValue(MOCK_OPTIONS);
    const mockOnRequest = sentryPagesPlugin(mockOptionsHandler);

    const MOCK_CONTEXT = {
      request: new Request('https://example.com'),
      functionPath: 'test',
      waitUntil: vi.fn(),
      passThroughOnException: vi.fn(),
      next: () => Promise.resolve(new Response('test')),
      env: { ASSETS: { fetch: vi.fn() } },
      params: {},
      data: {},
      pluginArgs: MOCK_OPTIONS,
    };

    await mockOnRequest(MOCK_CONTEXT);

    expect(mockOptionsHandler).toHaveBeenCalledTimes(1);
    expect(mockOptionsHandler).toHaveBeenLastCalledWith(MOCK_CONTEXT);
  });

  test('passes through the response from the handler', async () => {
    const response = new Response('test');
    const mockOnRequest = sentryPagesPlugin(MOCK_OPTIONS);

    const result = await mockOnRequest({
      request: new Request('https://example.com'),
      functionPath: 'test',
      waitUntil: vi.fn(),
      passThroughOnException: vi.fn(),
      next: () => Promise.resolve(response),
      env: { ASSETS: { fetch: vi.fn() } },
      params: {},
      data: {},
      pluginArgs: MOCK_OPTIONS,
    });

    // Response may be wrapped for streaming detection, verify content
    expect(result.status).toBe(response.status);
    expect(await result.text()).toBe('test');
  });

  test('OPTIONS requests bypass SDK instrumentation', async () => {
    const mockOptionsHandler = vi.fn().mockReturnValue(MOCK_OPTIONS);
    const mockOnRequest = sentryPagesPlugin(mockOptionsHandler);
    const mockNext = vi.fn().mockResolvedValue(new Response('options response'));

    const result = await mockOnRequest({
      request: new Request('https://example.com', { method: 'OPTIONS' }),
      functionPath: 'test',
      waitUntil: vi.fn(),
      passThroughOnException: vi.fn(),
      next: mockNext,
      env: { ASSETS: { fetch: vi.fn() } },
      params: {},
      data: {},
      pluginArgs: MOCK_OPTIONS,
    });

    expect(mockOptionsHandler).not.toHaveBeenCalled();
    expect(mockNext).toHaveBeenCalledTimes(1);
    expect(result.status).toBe(200);
  });

  test('HEAD requests bypass SDK instrumentation', async () => {
    const mockOptionsHandler = vi.fn().mockReturnValue(MOCK_OPTIONS);
    const mockOnRequest = sentryPagesPlugin(mockOptionsHandler);
    const mockNext = vi.fn().mockResolvedValue(new Response('head response'));

    const result = await mockOnRequest({
      request: new Request('https://example.com', { method: 'HEAD' }),
      functionPath: 'test',
      waitUntil: vi.fn(),
      passThroughOnException: vi.fn(),
      next: mockNext,
      env: { ASSETS: { fetch: vi.fn() } },
      params: {},
      data: {},
      pluginArgs: MOCK_OPTIONS,
    });

    expect(mockOptionsHandler).not.toHaveBeenCalled();
    expect(mockNext).toHaveBeenCalledTimes(1);
    expect(result.status).toBe(200);
  });

  test('HEAD requests do not write to the default isolation scope', async () => {
    const mockOnRequest = sentryPagesPlugin(MOCK_OPTIONS);

    await mockOnRequest({
      request: new Request('https://example.com', { method: 'HEAD' }),
      functionPath: 'test',
      waitUntil: vi.fn(),
      passThroughOnException: vi.fn(),
      next: async () => {
        setTag('head_tag', 'from-head-request');
        return new Response(null);
      },
      env: { ASSETS: { fetch: vi.fn() } },
      params: {},
      data: {},
      pluginArgs: MOCK_OPTIONS,
    });

    expect(getDefaultIsolationScope().getScopeData().tags).toEqual({});
  });

  test('GET requests are instrumented', async () => {
    const mockOptionsHandler = vi.fn().mockReturnValue(MOCK_OPTIONS);
    const mockOnRequest = sentryPagesPlugin(mockOptionsHandler);
    const mockNext = vi.fn().mockResolvedValue(new Response('get response'));

    await mockOnRequest({
      request: new Request('https://example.com', { method: 'GET' }),
      functionPath: 'test',
      waitUntil: vi.fn(),
      passThroughOnException: vi.fn(),
      next: mockNext,
      env: { ASSETS: { fetch: vi.fn() } },
      params: {},
      data: {},
      pluginArgs: MOCK_OPTIONS,
    });

    expect(mockOptionsHandler).toHaveBeenCalledTimes(1);
  });
});
