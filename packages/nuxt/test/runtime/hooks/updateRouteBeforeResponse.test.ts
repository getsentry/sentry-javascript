import { SENTRY_SEGMENT_NAME_SOURCE, SENTRY_OP } from '@sentry/conventions/attributes';
import { getActiveSpan, SentrySpan, spanToJSON } from '@sentry/core';
import { afterEach, describe, expect, it, type Mock, vi } from 'vitest';
import {
  isResentWithoutBaseURL,
  trackRootSpanRequest,
  updateRouteBeforeResponse,
} from '../../../src/runtime/hooks/updateRouteBeforeResponse';

vi.mock(import('@sentry/core'), async importOriginal => {
  const mod = await importOriginal();

  return {
    ...mod,
    getActiveSpan: vi.fn(),
  };
});

describe('updateRouteBeforeResponse', () => {
  const mockRootSpan = new SentrySpan({
    attributes: {
      [SENTRY_OP]: 'http.server',
    },
  });
  mockRootSpan.updateName = vi.fn();
  mockRootSpan.setAttribute = vi.fn();

  afterEach(() => {
    vi.resetAllMocks();
  });

  it('updates the transaction name for Nitro v2 matched routes', () => {
    (getActiveSpan as Mock).mockReturnValue(mockRootSpan);

    updateRouteBeforeResponse({
      _path: '/users/123',
      context: {
        matchedRoute: {
          path: '/users/:id',
        },
        params: {
          id: '123',
        },
      },
    } as never);

    expect(mockRootSpan.setAttribute).toHaveBeenCalledWith(SENTRY_SEGMENT_NAME_SOURCE, 'route');
    expect(mockRootSpan.setAttribute).toHaveBeenCalledWith('http.route', '/users/:id');
    expect(mockRootSpan.setAttribute).toHaveBeenCalledWith('params.id', '123');
    expect(mockRootSpan.setAttribute).toHaveBeenCalledWith('url.path.parameter.id', '123');
    expect(mockRootSpan.updateName).toHaveBeenCalledWith('GET /users/:id');
  });

  it('updates the transaction name for Nitro v3 matched routes', () => {
    (getActiveSpan as Mock).mockReturnValue(mockRootSpan);

    updateRouteBeforeResponse({
      path: '/users/123',
      context: {
        matchedRoute: {
          route: '/users/:id',
        },
        params: {
          id: '123',
        },
      },
    } as never);

    expect(mockRootSpan.setAttribute).toHaveBeenCalledWith(SENTRY_SEGMENT_NAME_SOURCE, 'route');
    expect(mockRootSpan.setAttribute).toHaveBeenCalledWith('http.route', '/users/:id');
    expect(mockRootSpan.setAttribute).toHaveBeenCalledWith('params.id', '123');
    expect(mockRootSpan.setAttribute).toHaveBeenCalledWith('url.path.parameter.id', '123');
    expect(mockRootSpan.updateName).toHaveBeenCalledWith('GET /users/:id');
  });
});

// No E2E test: it's just an experimental feature that needs its own app variant
describe('trackRootSpanRequest with a runtime base URL', () => {
  const APP_BASE_URL = '/shop/';

  function createRootSpan(): SentrySpan {
    return new SentrySpan({ name: 'GET', attributes: { [SENTRY_OP]: 'http.server' } });
  }

  function createRequest(path: string, route?: string): { path: string; context: object } {
    return { path, context: route ? { matchedRoute: { route } } : {} };
  }

  afterEach(() => {
    vi.resetAllMocks();
  });

  it('names the root span after the request that Nuxt sends again without the base URL', () => {
    const rootSpan = createRootSpan();
    (getActiveSpan as Mock).mockReturnValue(rootSpan);
    const resentRequest = createRequest('/users/123', '/users/:id');

    trackRootSpanRequest(createRequest('/shop/users/123'), APP_BASE_URL);
    trackRootSpanRequest(resentRequest, APP_BASE_URL);
    updateRouteBeforeResponse(resentRequest as never);

    expect(spanToJSON(rootSpan).name).toBe('GET /users/:id');
  });

  it.each([
    {
      inProcessRequest: 'a request with another path',
      earlierRequests: ['/shop/dashboard'],
      fetched: createRequest('/api/users/123', '/api/users/:id'),
    },
    {
      inProcessRequest: 'a later request that has the path of the page without the base URL',
      earlierRequests: ['/shop/shop/items/7', '/shop/items/7'],
      fetched: createRequest('/items/7', '/items/:id'),
    },
  ])('does not name the root span after $inProcessRequest', ({ earlierRequests, fetched }) => {
    const rootSpan = createRootSpan();
    (getActiveSpan as Mock).mockReturnValue(rootSpan);

    earlierRequests.forEach(pathname => trackRootSpanRequest(createRequest(pathname), APP_BASE_URL));
    trackRootSpanRequest(fetched, APP_BASE_URL);
    updateRouteBeforeResponse(fetched as never);

    expect(spanToJSON(rootSpan).name).toBe('GET');
  });
});

describe('isResentWithoutBaseURL', () => {
  // The paths are the ones that h3 v2 gives for these requests.
  it.each([
    { firstPath: '/shop?utm_source=newsletter', path: '/?utm_source=newsletter' },
    // Nuxt does not send the `?` of an empty query string again.
    { firstPath: '/shop/users/123?', path: '/users/123' },
  ])('is true for $firstPath that Nuxt sends again as $path', ({ firstPath, path }) => {
    expect(isResentWithoutBaseURL(firstPath, path, '/shop/')).toBe(true);
  });

  it.each([
    { reason: 'the app has no base URL', appBaseURL: '/', firstPath: '/users/123', path: '/users/123' },
    {
      reason: 'only the end of the first path is the same',
      appBaseURL: '/shop/',
      firstPath: '/shop/admin/orders',
      path: '/orders',
    },
  ])('is false when $reason', ({ appBaseURL, firstPath, path }) => {
    expect(isResentWithoutBaseURL(firstPath, path, appBaseURL)).toBe(false);
  });
});
