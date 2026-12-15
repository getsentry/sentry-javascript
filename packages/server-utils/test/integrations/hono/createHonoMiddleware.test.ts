import { setAsyncContextStrategy, withIsolationScope } from '@sentry/core';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

// Spy on the request/response handlers so we can assert exactly how many times they run.
let ownerRoute: string | undefined;
const requestHandler = vi.fn(() => () => ownerRoute);
const passedRequestHandler = vi.fn(() => () => '/users/:id');
const responseHandler = vi.fn();
const captureContextError = vi.fn();
vi.mock('../../../src/integrations/hono/middlewareHandlers', () => ({
  requestHandler: (...args: unknown[]) => requestHandler(...args),
  passedRequestHandler: (...args: unknown[]) => passedRequestHandler(...args),
  responseHandler: (...args: unknown[]) => responseHandler(...args),
  captureContextError: (...args: unknown[]) => captureContextError(...args),
}));

// eslint-disable-next-line import/first
import { setAsyncLocalStorageAsyncContextStrategy } from '../../../src/async-context';
// eslint-disable-next-line import/first
import { createHonoRequestMiddleware } from '../../../src/integrations/hono/createHonoMiddleware';

// Minimal fake Hono context — dedup only needs a stable object to mark, not a real Hono app.
// oxlint-disable-next-line typescript/no-explicit-any
const fakeContext = (): any => ({ req: {} });

describe('createHonoRequestMiddleware — duplicate registration handling', () => {
  beforeEach(() => {
    ownerRoute = undefined;
    requestHandler.mockClear();
    passedRequestHandler.mockClear();
    responseHandler.mockClear();
    captureContextError.mockClear();
  });

  it('runs request/response handling exactly once when two Sentry middlewares wrap the same request', async () => {
    const outer = createHonoRequestMiddleware({ runtime: 'node' });
    const inner = createHonoRequestMiddleware({ runtime: 'node' });
    const context = fakeContext();

    // Onion order: outer → inner → handler → inner → outer.
    await outer(context, async () => {
      await inner(context, async () => {});
    });

    expect(requestHandler).toHaveBeenCalledTimes(1);
    expect(responseHandler).toHaveBeenCalledTimes(1);
  });

  it('passes a deduplicated request straight through to next()', async () => {
    const context = fakeContext();
    const handler = vi.fn();

    await createHonoRequestMiddleware({ runtime: 'node' })(context, async () => {
      await createHonoRequestMiddleware({ runtime: 'node' })(context, handler);
    });

    expect(handler).toHaveBeenCalledTimes(1);
    expect(requestHandler).toHaveBeenCalledTimes(1);
    expect(responseHandler).toHaveBeenCalledTimes(1);
  });

  it('handles sequential requests sharing one isolation scope independently', async () => {
    const userShouldHandleError = (): boolean => true;
    const auto = createHonoRequestMiddleware({ runtime: 'node' });
    const manual = createHonoRequestMiddleware({ runtime: 'node', shouldHandleError: userShouldHandleError });
    setAsyncLocalStorageAsyncContextStrategy();
    onTestFinished(() => setAsyncContextStrategy(undefined));

    await withIsolationScope(async () => {
      const firstContext = fakeContext();
      await auto(firstContext, async () => {
        await manual(firstContext, async () => {});
      });

      const secondContext = fakeContext();
      await auto(secondContext, async () => {});

      expect(requestHandler).toHaveBeenCalledTimes(2);
      expect(responseHandler).toHaveBeenNthCalledWith(1, firstContext, userShouldHandleError);
      expect(responseHandler).toHaveBeenNthCalledWith(2, secondContext, undefined);
    });
  });

  it('handles independent requests independently (marker is per-context)', async () => {
    const middleware = createHonoRequestMiddleware({ runtime: 'node' });

    await middleware(fakeContext(), async () => {});
    await middleware(fakeContext(), async () => {});

    expect(requestHandler).toHaveBeenCalledTimes(2);
    expect(responseHandler).toHaveBeenCalledTimes(2);
  });

  // `app.all('*', c => innerApp.fetch(c.req.raw))`: the second app has a new context in the same isolation scope.
  it.each([
    { title: 'names a request that a wildcard route passed on', route: '/*', sameRequest: true },
    { title: 'does not name a different request from a wildcard route', route: '/*', sameRequest: false },
    { title: 'does not name a request that a specific route passed on', route: '/users/:id', sameRequest: true },
  ])('$title', async ({ route, sameRequest }) => {
    ownerRoute = route;
    setAsyncLocalStorageAsyncContextStrategy();
    onTestFinished(() => setAsyncContextStrategy(undefined));
    const middleware = createHonoRequestMiddleware({ runtime: 'node' });
    const raw = new Request('http://localhost/users/1');
    // oxlint-disable-next-line typescript/no-explicit-any
    const innerContext: any = { req: { raw: sameRequest ? raw : new Request(raw.url) } };

    await withIsolationScope(async () => {
      // oxlint-disable-next-line typescript/no-explicit-any
      await middleware({ req: { raw } } as any, async () => {
        await middleware(innerContext, async () => {});
      });
    });

    if (route === '/*' && sameRequest) {
      expect(passedRequestHandler).toHaveBeenCalledWith(innerContext);
    } else {
      expect(passedRequestHandler).not.toHaveBeenCalled();
    }
  });

  // A wildcard route that passes the request to one app and, after a 404, to a second app.
  it('names a request again when the wildcard route passes it to a second app', async () => {
    ownerRoute = '/*';
    setAsyncLocalStorageAsyncContextStrategy();
    onTestFinished(() => setAsyncContextStrategy(undefined));
    const middleware = createHonoRequestMiddleware({ runtime: 'node' });
    const raw = new Request('http://localhost/users/1');

    await withIsolationScope(async () => {
      // oxlint-disable-next-line typescript/no-explicit-any
      await middleware({ req: { raw } } as any, async () => {
        // oxlint-disable-next-line typescript/no-explicit-any
        await middleware({ req: { raw } } as any, async () => {});
        // oxlint-disable-next-line typescript/no-explicit-any
        await middleware({ req: { raw } } as any, async () => {});
      });
    });

    expect(passedRequestHandler).toHaveBeenCalledTimes(2);
  });

  it("uses a deduplicated middleware's shouldHandleError over the outer (auto) default", async () => {
    const userShouldHandleError = (): boolean => true;
    // Outer middleware mirrors the auto-instrumentation: registered first, no shouldHandleError.
    const auto = createHonoRequestMiddleware({ runtime: 'node' });
    // Inner middleware mirrors a manual `sentry({ shouldHandleError })`: deduplicated behind `auto`.
    const manual = createHonoRequestMiddleware({ runtime: 'node', shouldHandleError: userShouldHandleError });
    const context = fakeContext();

    await auto(context, async () => {
      await manual(context, async () => {});
    });

    // The request is still handled exactly once, but with the user's callback, not the default.
    expect(responseHandler).toHaveBeenCalledTimes(1);
    expect(responseHandler).toHaveBeenCalledWith(context, userShouldHandleError);
  });
});
