/**
 * @vitest-environment jsdom
 */
import { SENTRY_OP, SENTRY_SEGMENT_NAME_SOURCE, URL_TEMPLATE } from '@sentry/conventions/attributes';
import type { Span } from '@sentry/core';
import { createTransport, getCurrentScope, setCurrentClient, spanToJSON } from '@sentry/core';
import { act, cleanup, render } from '@testing-library/react';
import * as React from 'react';
import type { NavigateFunction, RouteObject } from 'react-router-6';
import {
  createRoutesFromChildren,
  matchRoutes,
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useNavigationType,
  useRoutes,
} from 'react-router-6';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BrowserClient } from '../src';
import { allRoutes } from '../src/reactrouter-compat-utils/instrumentation';
import {
  reactRouterV6BrowserTracingIntegration,
  withSentryReactRouterV6Routing,
  wrapUseRoutesV6,
} from '../src/reactrouterv6';

const SentryRoutes = withSentryReactRouterV6Routing(Routes);
const useSentryRoutes = wrapUseRoutesV6(useRoutes);

let navigate: NavigateFunction;

function NavigateGrabber(): null {
  const currentNavigate = useNavigate();
  React.useEffect(() => {
    navigate = currentNavigate;
  }, [currentNavigate]);
  return null;
}

function WithRoutesComponent(): React.ReactElement {
  return (
    <SentryRoutes>
      <Route path="/home" element={<div>Home</div>} />
      <Route
        path="/users/*"
        element={
          <SentryRoutes>
            <Route path=":id/settings" element={<div>Settings</div>} />
          </SentryRoutes>
        }
      />
      <Route
        path="/teams/*"
        element={
          <SentryRoutes>
            <Route
              path=":teamId/*"
              element={
                <SentryRoutes>
                  <Route path="members/:memberId" element={<div>Member</div>} />
                </SentryRoutes>
              }
            />
          </SentryRoutes>
        }
      />
    </SentryRoutes>
  );
}

function RoutesFromConfig({ routes }: { routes: RouteObject[] }): React.ReactElement | null {
  return useSentryRoutes(routes);
}

const memberRoutes: RouteObject[] = [{ path: 'members/:memberId', element: <div>Member</div> }];
const teamRoutes: RouteObject[] = [{ path: ':teamId/*', element: <RoutesFromConfig routes={memberRoutes} /> }];
const userRoutes: RouteObject[] = [{ path: ':id/settings', element: <div>Settings</div> }];
const rootRoutes: RouteObject[] = [
  { path: '/home', element: <div>Home</div> },
  { path: '/users/*', element: <RoutesFromConfig routes={userRoutes} /> },
  { path: '/teams/*', element: <RoutesFromConfig routes={teamRoutes} /> },
];

function WithUseRoutes(): React.ReactElement {
  return <RoutesFromConfig routes={rootRoutes} />;
}

describe('descendant `<Routes>` mounting', () => {
  let rootSpans: Span[];

  function setup(): void {
    const client = new BrowserClient({
      integrations: [],
      tracesSampleRate: 1,
      traceLifecycle: 'static',
      transport: () => createTransport({ recordDroppedEvent: () => undefined }, _ => Promise.resolve({})),
      stackParser: () => [],
    });
    setCurrentClient(client);
    client.on('spanStart', span => {
      if (['pageload', 'navigation'].includes(spanToJSON(span).attributes[SENTRY_OP] as string)) {
        rootSpans.push(span);
      }
    });
    client.addIntegration(
      reactRouterV6BrowserTracingIntegration({
        useLocation,
        useNavigationType,
        createRoutesFromChildren,
        matchRoutes,
      }),
    );
  }

  function getRootSpans(): unknown[] {
    return rootSpans.map(span => {
      const { name, attributes } = spanToJSON(span);
      return [attributes[SENTRY_OP], name, attributes[URL_TEMPLATE], attributes[SENTRY_SEGMENT_NAME_SOURCE]];
    });
  }

  function renderAt(pathname: string, children: React.ReactNode): void {
    render(
      <MemoryRouter initialEntries={[pathname]}>
        <NavigateGrabber />
        {children}
      </MemoryRouter>,
    );
  }

  beforeEach(() => {
    rootSpans = [];
    getCurrentScope().setClient(undefined);
    allRoutes.clear();
  });

  afterEach(() => {
    cleanup();
    rootSpans.forEach(span => span.end());
  });

  describe.each([
    ['withSentryReactRouterV6Routing', WithRoutesComponent],
    ['wrapUseRoutesV6', WithUseRoutes],
  ])('%s', (_, App) => {
    it('names the pageload after the descendant route it started on', () => {
      setup();
      renderAt('/users/1/settings', <App />);

      expect(getRootSpans()).toEqual([['pageload', '/users/:id/settings', '/users/:id/settings', 'route']]);
    });

    it('does not rename the open pageload span when navigating into descendant routes', () => {
      setup();
      renderAt('/home', <App />);
      act(() => navigate('/users/1/settings'));

      expect(getRootSpans()).toEqual([
        ['pageload', '/home', '/home', 'route'],
        ['navigation', '/users/:id/settings', '/users/:id/settings', 'route'],
      ]);
    });

    it('does not rename the open span when several levels of descendant routes mount at once', () => {
      setup();
      renderAt('/home', <App />);
      act(() => navigate('/teams/1/members/2'));

      expect(getRootSpans()).toEqual([
        ['pageload', '/home', '/home', 'route'],
        ['navigation', '/teams/:teamId/members/:memberId', '/teams/:teamId/members/:memberId', 'route'],
      ]);
    });

    it('does not rename the previous navigation span when navigating between descendant routes', () => {
      setup();
      renderAt('/home', <App />);
      act(() => navigate('/users/1/settings'));
      act(() => navigate('/teams/1/members/2'));

      expect(getRootSpans()).toEqual([
        ['pageload', '/home', '/home', 'route'],
        ['navigation', '/users/:id/settings', '/users/:id/settings', 'route'],
        ['navigation', '/teams/:teamId/members/:memberId', '/teams/:teamId/members/:memberId', 'route'],
      ]);
    });
  });

  describe('descendant routes mounting late at the same location', () => {
    let showDescendant: () => void = () => undefined;

    function Late({ children }: { children: React.ReactElement }): React.ReactElement | null {
      const [isLoaded, setIsLoaded] = React.useState(false);
      React.useEffect(() => {
        showDescendant = () => setIsLoaded(true);
      }, []);
      return isLoaded ? children : null;
    }

    function OuterWithLocationOverride({ children }: { children: React.ReactNode }): React.ReactElement {
      return <SentryRoutes location={useLocation().pathname}>{children}</SentryRoutes>;
    }

    function InnerWithLocationOverride(): React.ReactElement | null {
      return useSentryRoutes(userRoutes, { pathname: useLocation().pathname });
    }

    const innerRoutes = (
      <SentryRoutes>
        <Route path=":id/settings" element={<div>Settings</div>} />
      </SentryRoutes>
    );

    const innerRoutesWithOverride = <InnerWithLocationOverride />;

    it.each([
      ['without a location override', SentryRoutes, innerRoutes],
      ['when the outer location override drops the query', OuterWithLocationOverride, innerRoutes],
      ['when the inner location override drops the query', SentryRoutes, innerRoutesWithOverride],
    ])('still names the open span %s', (_, Outer, inner) => {
      setup();
      renderAt(
        '/users/1/settings?tab=a',
        <Outer>
          <Route path="/users/*" element={<Late>{inner}</Late>} />
        </Outer>,
      );
      expect(getRootSpans()).not.toEqual([['pageload', '/users/:id/settings', '/users/:id/settings', 'route']]);

      act(() => showDescendant());
      expect(getRootSpans()).toEqual([['pageload', '/users/:id/settings', '/users/:id/settings', 'route']]);
    });
  });

  it('does not rename the open span on a replacing navigation, which starts no span of its own', () => {
    setup();
    renderAt('/home', <WithRoutesComponent />);
    act(() => navigate('/teams/1/members/2', { replace: true }));

    expect(getRootSpans()).toEqual([['pageload', '/home', '/home', 'route']]);
  });
});
