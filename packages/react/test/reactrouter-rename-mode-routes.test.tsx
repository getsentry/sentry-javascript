/**
 * @vitest-environment jsdom
 */
import { SENTRY_OP, SENTRY_ORIGIN, SENTRY_SEGMENT_NAME_SOURCE, URL_TEMPLATE } from '@sentry/conventions/attributes';
import type { Span } from '@sentry/core';
import { createTransport, getActiveSpan, getRootSpan, setCurrentClient, spanToJSON } from '@sentry/core';
import { act } from '@testing-library/react';
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import {
  BrowserRouter,
  createRoutesFromChildren,
  matchRoutes,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useNavigationType,
  useRoutes,
} from 'react-router';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { BrowserClient, browserTracingIntegration } from '../src';
import { wrapReactRouterRouting, wrapUseRoutes } from '../src/reactrouter.compat';

const mockStartBrowserTracingPageLoadSpan = vi.fn();
const mockStartBrowserTracingNavigationSpan = vi.fn();

vi.mock('@sentry/browser', async requireActual => {
  const actual = (await requireActual()) as any;
  return {
    ...actual,
    startBrowserTracingNavigationSpan: (...args: unknown[]) => {
      mockStartBrowserTracingNavigationSpan(...args);
      return actual.startBrowserTracingNavigationSpan(...args);
    },
    startBrowserTracingPageLoadSpan: (...args: unknown[]) => {
      mockStartBrowserTracingPageLoadSpan(...args);
      return actual.startBrowserTracingPageLoadSpan(...args);
    },
  };
});

function activeRootSpan(): Span {
  return getRootSpan(getActiveSpan() as Span);
}

const routingOptions = { useLocation, useNavigationType, createRoutesFromChildren, matchRoutes };
const SentryRoutes = wrapReactRouterRouting(Routes, routingOptions);
const sentryUseRoutes = wrapUseRoutes(useRoutes, { useLocation, useNavigationType, matchRoutes });

let navigate: ReturnType<typeof useNavigate>;

function Navigator(): null {
  const navigateHere = useNavigate();
  React.useEffect(() => {
    navigate = navigateHere;
  }, [navigateHere]);
  return null;
}

function ProjectRoutes(): React.ReactElement {
  return (
    <SentryRoutes>
      <Route path="views/:viewId" element={<div>View</div>} />
    </SentryRoutes>
  );
}

function SettingsRoutes(): React.ReactElement | null {
  return sentryUseRoutes([{ path: 'tabs/:tab', element: <div>Tab</div> }]);
}

function App(): React.ReactElement {
  return (
    <BrowserRouter>
      <Navigator />
      <SentryRoutes>
        <Route path="/" element={<div>Home</div>} />
        <Route path="/users/:id" element={<div>User</div>} />
        <Route path="/projects/:projectId/*" element={<ProjectRoutes />} />
        <Route path="/settings/*" element={<SettingsRoutes />} />
      </SentryRoutes>
    </BrowserRouter>
  );
}

// Browser tracing instruments the history once per page, so all tests
// share one client and one rendered app.
describe('<Routes> and useRoutes wrappers with React Router functions and plain browser tracing', () => {
  let pageloadSpan: Span;

  beforeAll(() => {
    window.history.replaceState({}, '', '/projects/1/views/2');
    const client = new BrowserClient({
      integrations: [],
      tracesSampleRate: 1,
      transport: () => createTransport({ recordDroppedEvent: () => undefined }, _ => Promise.resolve({})),
      stackParser: () => [],
    });
    setCurrentClient(client);
    client.init();
    // Without a click, browser tracing takes a navigation soon after the
    // page load for a redirect.
    client.addIntegration(browserTracingIntegration({ detectRedirects: false }));
    pageloadSpan = activeRootSpan();
    // Testing Library unmounts what `render` mounts after each test.
    act(() => createRoot(document.body.appendChild(document.createElement('div'))).render(<App />));
  });

  it('names the page load span by the route of a descendant <Routes>', () => {
    expect(spanToJSON(pageloadSpan)).toMatchObject({
      name: '/projects/:projectId/views/:viewId',
      attributes: {
        [SENTRY_OP]: 'pageload',
        [SENTRY_ORIGIN]: 'auto.pageload.browser',
        [SENTRY_SEGMENT_NAME_SOURCE]: 'route',
        [URL_TEMPLATE]: '/projects/:projectId/views/:viewId',
      },
    });
  });

  it.each([
    ['/users/3', '/users/:id'],
    ['/projects/4/views/5', '/projects/:projectId/views/:viewId'],
    ['/settings/tabs/general', '/settings/tabs/:tab'],
  ])('names the navigation span to %s by the route', (path, route) => {
    const before = activeRootSpan();
    act(() => navigate(path));

    const span = activeRootSpan();
    expect(span).not.toBe(before);
    expect(spanToJSON(span)).toMatchObject({
      name: route,
      attributes: {
        [SENTRY_OP]: 'navigation',
        [SENTRY_ORIGIN]: 'auto.navigation.browser',
        [SENTRY_SEGMENT_NAME_SOURCE]: 'route',
        [URL_TEMPLATE]: route,
      },
    });
  });

  it('names the navigation span of a back navigation by the route', async () => {
    const before = activeRootSpan();
    act(() => window.history.back());

    await vi.waitFor(() => expect(activeRootSpan()).not.toBe(before));
    await vi.waitFor(() => expect(spanToJSON(activeRootSpan()).name).toBe('/projects/:projectId/views/:viewId'));
  });

  it('starts no span of its own', () => {
    expect(mockStartBrowserTracingPageLoadSpan).not.toHaveBeenCalled();
    expect(mockStartBrowserTracingNavigationSpan).not.toHaveBeenCalled();
  });

  it('wraps a component or hook once', () => {
    expect(wrapReactRouterRouting(SentryRoutes, routingOptions)).toBe(SentryRoutes);
    expect(wrapUseRoutes(sentryUseRoutes, routingOptions)).toBe(sentryUseRoutes);
  });
});
