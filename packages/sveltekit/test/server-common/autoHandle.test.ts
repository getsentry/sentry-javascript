import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as HandleModule from '../../src/server-common/handle';
import type { Handle } from '../../src/server-common/handleTypes';

function mockEvent(): Parameters<Handle>[0]['event'] {
  return {
    cookies: {} as any,
    fetch: () => Promise.resolve({} as any),
    getClientAddress: () => '',
    locals: {},
    params: {},
    platform: {},
    request: {
      method: 'GET',
      headers: {
        get: () => null,
        append: () => {},
        delete: () => {},
        forEach: () => {},
        has: () => false,
        set: () => {},
      },
    } as any,
    route: { id: '/users' },
    setHeaders: () => {},
    url: new URL('http://localhost:3000/users'),
    isDataRequest: false,
  } as Parameters<Handle>[0]['event'];
}

describe('_INTERNAL_autoSentryHandle', () => {
  let handleModule: typeof HandleModule;

  beforeEach(async () => {
    // The module remembers that `sentryHandle` was called.
    vi.resetModules();
    handleModule = await import('../../src/server-common/handle');
  });

  it('handles the request when the app has no `sentryHandle`', async () => {
    const resolve = vi.fn().mockResolvedValue({ status: 200, headers: {}, body: '' });
    const event = mockEvent();

    await handleModule._INTERNAL_autoSentryHandle()({ event, resolve });

    expect(resolve).toHaveBeenCalledWith(event, { transformPageChunk: expect.any(Function) });
  });

  it('only resolves the request when the app has a `sentryHandle`', async () => {
    const resolve = vi.fn().mockResolvedValue({ status: 200, headers: {}, body: '' });
    const event = mockEvent();
    const autoHandle = handleModule._INTERNAL_autoSentryHandle();

    handleModule.sentryHandle({ injectFetchProxyScript: false });
    await autoHandle({ event, resolve });

    expect(resolve).toHaveBeenCalledWith(event);
  });
});
