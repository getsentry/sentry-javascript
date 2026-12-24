/**
 * @vitest-environment jsdom
 */
import {
  SENTRY_OP,
  SENTRY_ORIGIN,
  SENTRY_SEGMENT_NAME_SOURCE,
  URL_PATH,
  URL_TEMPLATE,
} from '@sentry/conventions/attributes';
import type { Span } from '@sentry/core';
import {
  createTransport,
  getActiveSpan,
  getCurrentScope,
  getRootSpan,
  setCurrentClient,
  spanToJSON,
  updateSpanName,
} from '@sentry/core';
import { act, cleanup, render } from '@testing-library/react';
import * as React from 'react';
import * as ReactRouter from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  autoInstrumentCreateBrowserRouter,
  autoInstrumentCreateMemoryRouter,
  autoInstrumentRoutes,
  autoInstrumentUseRoutes,
  BrowserClient,
  browserTracingIntegration,
  startBrowserTracingPageLoadSpan,
  wrapCreateBrowserRouter,
  wrapReactRouterRouting,
} from '../src';
import { reactRouterBrowserTracingIntegration } from '../src/react-router';

const client = new BrowserClient({
  integrations: [],
  tracesSampleRate: 1,
  transport: () => createTransport({ recordDroppedEvent: () => undefined }, _ => Promise.resolve({})),
  stackParser: () => [],
});

// Browser tracing instruments the history once per page, so all tests
// share one client.
beforeAll(() => {
  setCurrentClient(client);
  client.init();
  // Without a click, browser tracing takes a navigation soon after the page
  // load for a redirect.
  client.addIntegration(browserTracingIntegration({ detectRedirects: false }));
});

function activeRootSpan(): Span | undefined {
  const span = getActiveSpan();
  return span && getRootSpan(span);
}

/** Starts the span that `browserTracingIntegration()` starts for a page load of `url`. */
function loadPage(url: string, origin = 'auto.pageload.browser'): Span {
  window.history.replaceState({}, '', url);
  return startBrowserTracingPageLoadSpan(client, {
    name: 'Pageload',
    attributes: { [SENTRY_SEGMENT_NAME_SOURCE]: 'url', [SENTRY_ORIGIN]: origin },
  }) as Span;
}

function expectRoute(span: Span | undefined, op: 'pageload' | 'navigation', route: string): void {
  expect(spanToJSON(span as Span)).toMatchObject({
    name: route,
    attributes: {
      [SENTRY_OP]: op,
      [SENTRY_ORIGIN]: `auto.${op}.browser`,
      [SENTRY_SEGMENT_NAME_SOURCE]: 'route',
      [URL_TEMPLATE]: route,
    },
  });
  expect(getCurrentScope().getScopeData().transactionName).toBe(route);
}

function expectNoRoute(span: Span | undefined, op: 'pageload' | 'navigation'): void {
  const { name, attributes } = spanToJSON(span as Span);
  expect(name).toBe(op === 'pageload' ? 'Pageload' : 'Navigation');
  expect(attributes).toMatchObject({ [SENTRY_OP]: op, [SENTRY_SEGMENT_NAME_SOURCE]: 'url' });
  expect(attributes).not.toHaveProperty([URL_TEMPLATE]);
}

describe('with plain browser tracing', () => {
  const { createBrowserRouter, createHashRouter, createMemoryRouter, Route, Routes, useRoutes } = ReactRouter;
  const { BrowserRouter, HashRouter, MemoryRouter } = ReactRouter;

  describe('data routers', () => {
    const createSentryBrowserRouter = autoInstrumentCreateBrowserRouter(createBrowserRouter);
    const createSentryHashRouter = autoInstrumentCreateBrowserRouter(createHashRouter);
    let router: ReturnType<typeof createBrowserRouter> | undefined;

    afterEach(() => {
      router?.dispose();
    });

    it.each([
      ['a parameter', '/users/5', [{ path: '/users/:id' }], '/users/:id'],
      ['the root', '/', [{ path: '/' }], '/'],
      ['a trailing slash and a query', '/users/5/?tab=1#top', [{ path: '/users/:id' }], '/users/:id'],
      ['an encoded URL', '/users/%C3%BC%20x', [{ path: '/users/:id' }], '/users/:id'],
      [
        'nested, pathless and index routes',
        '/users/5',
        [{ path: '/', children: [{ children: [{ path: 'users/:id', children: [{ index: true }] }] }] }],
        '/users/:id',
      ],
      [
        'an absolute child path',
        '/users/5/posts',
        [{ path: '/users/:id', children: [{ path: '/users/:id/posts' }] }],
        '/users/:id/posts',
      ],
      ['a splat', '/files/a/b', [{ path: '/files/*' }], '/files/*'],
      ['a catch-all route', '/nope/x', [{ path: '/' }, { path: '*' }], '/*'],
      ['an optional segment', '/about', [{ path: '/:lang?/about' }], '/:lang?/about'],
    ])('names the page load span with %s', (_name, url, routes, route) => {
      const span = loadPage(url);
      router = createSentryBrowserRouter(routes);
      expectRoute(span, 'pageload', route);
    });

    it.each(['/app', '/app/'])('adds the basename %s', async basename => {
      const span = loadPage('/app/users/5');
      router = createSentryBrowserRouter([{ path: '/users/:id' }, { path: '/' }], { basename });
      expectRoute(span, 'pageload', '/app/users/:id');

      await router.navigate('/');
      expectRoute(activeRootSpan(), 'navigation', '/app');
    });

    it('names the spans of push, replace and back navigations', async () => {
      const pageloadSpan = loadPage('/');
      router = createSentryBrowserRouter([{ path: '/' }, { path: '/users/:id' }, { path: '/teams/:team' }]);

      await router.navigate('/users/7');
      const pushSpan = activeRootSpan();
      expect(pushSpan).not.toBe(pageloadSpan);
      expectRoute(pushSpan, 'navigation', '/users/:id');

      await router.navigate('/teams/a', { replace: true });
      const replaceSpan = activeRootSpan();
      expect(replaceSpan).not.toBe(pushSpan);
      expectRoute(replaceSpan, 'navigation', '/teams/:team');

      await router.navigate(-1);
      await vi.waitFor(() => expect(router?.state.location.pathname).toBe('/'));
      expect(activeRootSpan()).not.toBe(replaceSpan);
      expectRoute(activeRootSpan(), 'navigation', '/');
      expectRoute(pageloadSpan, 'pageload', '/');
    });

    it('names the span of a navigation that only changes the query', async () => {
      loadPage('/users/5');
      router = createSentryBrowserRouter([{ path: '/users/:id' }]);
      const before = activeRootSpan();
      await router.navigate('/users/5?tab=2');
      expect(activeRootSpan()).not.toBe(before);
      expectRoute(activeRootSpan(), 'navigation', '/users/:id');
    });

    it('names the spans of a hash router', async () => {
      const span = loadPage('/index.html?q=1#/users/5?tab=1');
      router = createSentryHashRouter([{ path: '/users/:id' }, { path: '/about' }]);
      expectRoute(span, 'pageload', '/users/:id');

      await router.navigate('/about');
      expectRoute(activeRootSpan(), 'navigation', '/about');
    });

    it('keeps the name of browser tracing for an unknown URL', async () => {
      const span = loadPage('/nope');
      router = createSentryBrowserRouter([{ path: '/', errorElement: <div />, children: [{ path: 'users/:id' }] }]);
      expectNoRoute(span, 'pageload');

      await router.navigate('/users');
      expectNoRoute(activeRootSpan(), 'navigation');
    });

    it('names the spans of routes with a route-level lazy function', async () => {
      const span = loadPage('/users/5');
      let load: () => void = () => undefined;
      router = createSentryBrowserRouter([
        {
          path: '/users/:id',
          lazy: () => new Promise(resolve => (load = () => resolve({ Component: () => null }))),
        },
        { path: '/teams/:team', lazy: async () => ({ Component: () => null }) },
      ]);
      expectRoute(span, 'pageload', '/users/:id');
      load();
      await vi.waitFor(() => expect(router?.state.initialized).toBe(true));

      await router.navigate('/teams/a');
      expectRoute(activeRootSpan(), 'navigation', '/teams/:team');
    });

    describe('with patchRoutesOnNavigation', () => {
      function createPatchedRouter(): { patch: () => void } {
        const patches: (() => void)[] = [];
        router = createSentryBrowserRouter([{ id: 'users', path: '/users' }, { path: '/:slug' }], {
          patchRoutesOnNavigation: ({ path, patch }) =>
            new Promise(resolve => {
              if (path.startsWith('/users/')) patch('users', [{ path: ':id' }]);
              if (path === '/about') patch(null, [{ path: '/about' }]);
              patches.push(resolve);
            }),
        });
        return { patch: () => patches.forEach(resolve => resolve()) };
      }

      it.each([
        ['/users/5', '/users/:id'],
        ['/about', '/about'],
      ])('names the page load span of %s when the routes are known', async (url, route) => {
        const span = loadPage(url);
        const { patch } = createPatchedRouter();
        expectNoRoute(span, 'pageload');

        await vi.waitFor(() => {
          patch();
          expect(router?.state.initialized).toBe(true);
        });
        expectRoute(span, 'pageload', route);
      });

      it('does not name a page load span that ended before', async () => {
        const span = loadPage('/users/5');
        const { patch } = createPatchedRouter();
        span.end();

        await vi.waitFor(() => {
          patch();
          expect(router?.state.initialized).toBe(true);
        });
        expectNoRoute(span, 'pageload');
      });

      it('does not name a page load span that a navigation replaced', async () => {
        const span = loadPage('/about');
        const { patch } = createPatchedRouter();
        const navigation = router?.navigate('/users/7');
        await vi.waitFor(() => {
          patch();
          expect(router?.state.location.pathname).toBe('/users/7');
        });
        await navigation;

        expectNoRoute(span, 'pageload');
        expectRoute(activeRootSpan(), 'navigation', '/users/:id');
      });
    });

    it('does not name a span that started for another URL', () => {
      const span = loadPage('/users/5');
      span.setAttribute(URL_PATH, '/before-redirect');
      router = createSentryBrowserRouter([{ path: '/users/:id' }]);
      expectNoRoute(span, 'pageload');
    });

    it('names the page load span once for two wrapped copies', () => {
      const span = loadPage('/users/5');
      router = autoInstrumentCreateBrowserRouter(createSentryBrowserRouter)([{ path: '/users/:id' }]);
      expectRoute(span, 'pageload', '/users/:id');
    });

    it('works without an active span', async () => {
      loadPage('/users/5').end();
      expect(getActiveSpan()).toBeUndefined();
      router = createSentryBrowserRouter([{ path: '/users/:id' }]);
      expect(router.state.location.pathname).toBe('/users/5');
      expect(getActiveSpan()).toBeUndefined();
    });

    it('keeps a name that the user set', () => {
      const span = loadPage('/users/5');
      updateSpanName(span, 'my name');
      router = createSentryBrowserRouter([{ path: '/users/:id' }]);
      expect(spanToJSON(span).name).toBe('my name');
    });

    it('keeps the name of a span of a React Router integration', () => {
      const span = loadPage('/users/5', 'auto.pageload.react.reactrouter_v7');
      router = createSentryBrowserRouter([{ path: '/users/:id' }]);
      expectNoRoute(span, 'pageload');
    });

    describe('createMemoryRouter', () => {
      const createSentryMemoryRouter = autoInstrumentCreateMemoryRouter(createMemoryRouter);

      it('names the page load span by the first route only', async () => {
        const span = loadPage('/');
        router = createSentryMemoryRouter([{ path: '/users/:id' }, { path: '/about' }], {
          initialEntries: ['/users/5', '/about'],
          initialIndex: 0,
        });
        expect(spanToJSON(span)).toMatchObject({
          name: '/users/:id',
          attributes: { [SENTRY_SEGMENT_NAME_SOURCE]: 'route' },
        });

        await router.navigate('/about');
        expect(activeRootSpan()).toBe(span);
        expect(spanToJSON(span).name).toBe('/users/:id');
      });

      it('gives way to a router that uses the URL', () => {
        const span = loadPage('/users/5');
        createSentryMemoryRouter([{ path: '/' }]).dispose();
        expect(spanToJSON(span).name).toBe('/');
        router = createSentryBrowserRouter([{ path: '/users/:id' }]);
        expectRoute(span, 'pageload', '/users/:id');

        createSentryMemoryRouter([{ path: '/' }]).dispose();
        expectRoute(span, 'pageload', '/users/:id');
      });

      it('does not name a navigation span', async () => {
        loadPage('/');
        window.history.pushState({}, '', '/widget');
        createSentryMemoryRouter([{ path: '/' }]).dispose();
        expectNoRoute(activeRootSpan(), 'navigation');
      });
    });
  });

  describe('Routes and useRoutes', () => {
    const { matchRoutes, useHref, useLocation, useNavigate, UNSAFE_RouteContext, createRoutesFromChildren } =
      ReactRouter;
    const options = { matchRoutes, useHref, useLocation, UNSAFE_RouteContext, createRoutesFromChildren } as any;
    const SentryRoutes = autoInstrumentRoutes(Routes, options);
    const useSentryRoutes = autoInstrumentUseRoutes(useRoutes, options);

    let navigate: ReturnType<typeof useNavigate>;
    function Navigator(): null {
      navigate = useNavigate();
      return null;
    }

    function Project(): React.ReactElement {
      return (
        <SentryRoutes>
          <Route index element={<p>Project</p>} />
          <Route path="views/:viewId/*" element={<View />} />
        </SentryRoutes>
      );
    }
    function View(): React.ReactElement | null {
      return useSentryRoutes([{ path: '/' }, { path: '/tabs/:tab', element: <p>Tab</p> }]);
    }
    function Settings(): React.ReactElement | null {
      return useSentryRoutes([{ path: 'tabs/:tab', element: <p>Tab</p> }]);
    }

    const appRoutes = (
      <SentryRoutes>
        <Route path="/" element={<p>Home</p>} />
        <Route path="/users/:id" element={<p>User</p>} />
        <Route path="/projects/:projectId/*" element={<Project />} />
        <Route path="/settings" element={<ReactRouter.Outlet />}>
          <Route path="*" element={<Settings />} />
        </Route>
      </SentryRoutes>
    );

    afterEach(cleanup);

    const PATHS = [
      ['/', '/'],
      ['/users/3', '/users/:id'],
      ['/projects/4', '/projects/:projectId'],
      ['/projects/4/views/5', '/projects/:projectId/views/:viewId'],
      ['/projects/4/views/5/tabs/a', '/projects/:projectId/views/:viewId/tabs/:tab'],
      ['/settings/tabs/general', '/settings/tabs/:tab'],
      ['/settings/other', '/settings/*'],
    ] as const;

    it.each(PATHS)('names the page load span of %s', (path, route) => {
      const span = loadPage(path);
      render(<BrowserRouter>{appRoutes}</BrowserRouter>);
      expectRoute(span, 'pageload', route);
    });

    it('names the spans of navigations', async () => {
      loadPage('/users/1');
      render(
        <BrowserRouter>
          <Navigator />
          {appRoutes}
        </BrowserRouter>,
      );
      for (const [path, route] of PATHS) {
        const before = activeRootSpan();
        await act(async () => navigate(path));
        expect(activeRootSpan()).not.toBe(before);
        expectRoute(activeRootSpan(), 'navigation', route);
      }

      await act(async () => navigate('/users/2', { replace: true }));
      expectRoute(activeRootSpan(), 'navigation', '/users/:id');

      const before = activeRootSpan();
      await act(async () => {
        window.history.back();
        await vi.waitFor(() => expect(activeRootSpan()).not.toBe(before));
      });
      expectRoute(activeRootSpan(), 'navigation', '/settings/tabs/:tab');
    });

    it('adds the basename', () => {
      const span = loadPage('/app/projects/4/views/5');
      render(<BrowserRouter basename="/app">{appRoutes}</BrowserRouter>);
      expectRoute(span, 'pageload', '/app/projects/:projectId/views/:viewId');
    });

    it('names the spans of a hash router', async () => {
      const span = loadPage('/index.html#/projects/4/views/5');
      render(
        <HashRouter>
          <Navigator />
          {appRoutes}
        </HashRouter>,
      );
      expectRoute(span, 'pageload', '/projects/:projectId/views/:viewId');

      await act(async () => navigate('/users/3'));
      expectRoute(activeRootSpan(), 'navigation', '/users/:id');
    });

    it('names the page load span by descendant routes of a data router', () => {
      const span = loadPage('/app/projects/4/views/5');
      const router = autoInstrumentCreateBrowserRouter(createBrowserRouter)(
        [{ path: '/', children: [{ path: 'projects/:projectId/*', element: <Project /> }] }],
        { basename: '/app' },
      );
      expectRoute(span, 'pageload', '/app/projects/:projectId/*');
      render(<ReactRouter.RouterProvider router={router} />);
      expectRoute(span, 'pageload', '/app/projects/:projectId/views/:viewId');
      router.dispose();
    });

    it('names the span before a lazy component has loaded', async () => {
      loadPage('/');
      let load: () => void = () => undefined;
      const Lazy = React.lazy(
        () => new Promise<{ default: React.FC }>(resolve => (load = () => resolve({ default: Settings }))),
      );
      render(
        <BrowserRouter>
          <Navigator />
          <React.Suspense fallback={null}>
            <SentryRoutes>
              <Route path="/" element={<p>Home</p>} />
              <Route path="/lazy/*" element={<Lazy />} />
            </SentryRoutes>
          </React.Suspense>
        </BrowserRouter>,
      );
      await act(async () => navigate('/lazy/tabs/a'));
      expectRoute(activeRootSpan(), 'navigation', '/lazy/*');

      await act(async () => load());
      expectRoute(activeRootSpan(), 'navigation', '/lazy/tabs/:tab');
    });

    it('takes a route without a wildcard over the wildcard of another <Routes>', () => {
      const span = loadPage('/users/5');
      render(
        <BrowserRouter>
          <SentryRoutes>
            <Route path="*" element={<nav />} />
          </SentryRoutes>
          <SentryRoutes>
            <Route path="/users/*" element={<nav />} />
          </SentryRoutes>
          {appRoutes}
          <SentryRoutes>
            <Route path="/users/*" element={<nav />} />
          </SentryRoutes>
        </BrowserRouter>,
      );
      expectRoute(span, 'pageload', '/users/:id');
    });

    it('keeps the name of browser tracing for an unknown URL', () => {
      const span = loadPage('/nope');
      render(<BrowserRouter>{appRoutes}</BrowserRouter>);
      expectNoRoute(span, 'pageload');
    });

    it('does not name the span by the location of a memory router or of the location prop', () => {
      const span = loadPage('/modal');
      const { getAllByText } = render(
        <>
          <MemoryRouter initialEntries={['/users/5']}>{appRoutes}</MemoryRouter>
          <BrowserRouter>
            <SentryRoutes location="/users/5?tab=1">
              <Route path="/users/:id" element={<p>User</p>} />
            </SentryRoutes>
          </BrowserRouter>
        </>,
      );
      expect(getAllByText('User')).toHaveLength(2);
      expectNoRoute(span, 'pageload');
    });

    it('renders without an active span and keeps the state of the routes', async () => {
      loadPage('/users/5').end();
      const Counter = (): React.ReactElement => {
        const [count, setCount] = React.useState(0);
        return <button onClick={() => setCount(count + 1)}>{count}</button>;
      };
      const app = (
        <BrowserRouter>
          <SentryRoutes>
            <Route path="/users/:id" element={<Counter />} />
          </SentryRoutes>
        </BrowserRouter>
      );
      const { getByRole, rerender } = render(app);
      act(() => getByRole('button').click());
      rerender(app);
      expect(getByRole('button').textContent).toBe('1');
    });
  });
});

describe('with a React Router integration', () => {
  // The last test of the file, because the integration stays on the client.
  it('leaves all spans to a function that the app wrapped by hand', async () => {
    client.addIntegration({ ...reactRouterBrowserTracingIntegration({ instrumentPageLoad: false }), name: 'test' });
    const { createBrowserRouter, matchRoutes, useHref, useLocation, createRoutesFromChildren } = ReactRouter;
    const { UNSAFE_RouteContext, BrowserRouter, Route, Routes } = ReactRouter;

    const pageloadSpan = loadPage('/users/5', 'auto.pageload.react.reactrouter');
    const updateName = vi.spyOn(pageloadSpan, 'updateName');
    const router = wrapCreateBrowserRouter(autoInstrumentCreateBrowserRouter(createBrowserRouter))([
      { path: '/users/:id' },
    ]);
    expect(spanToJSON(pageloadSpan).name).toBe('/users/:id');
    expect(updateName).toHaveBeenCalledTimes(1);
    router.dispose();

    const SentryRoutes = wrapReactRouterRouting(
      autoInstrumentRoutes(Routes as React.FC<any>, {
        matchRoutes: matchRoutes as any,
        useHref,
        useLocation,
        createRoutesFromChildren: createRoutesFromChildren as any,
        UNSAFE_RouteContext: UNSAFE_RouteContext as any,
      }),
    );
    const span = loadPage('/users/6', 'auto.pageload.react.reactrouter');
    const { getByText } = render(
      <BrowserRouter>
        <SentryRoutes>
          <Route path="/users/:id" element={<p>User</p>} />
        </SentryRoutes>
      </BrowserRouter>,
    );
    expect(getByText('User')).toBeDefined();
    expect(spanToJSON(span)).toMatchObject({
      name: '/users/:id',
      attributes: { [SENTRY_ORIGIN]: 'auto.pageload.react.reactrouter' },
    });
  });
});
