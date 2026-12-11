/**
 * @vitest-environment jsdom
 */
import { SENTRY_OP, SENTRY_ORIGIN, SENTRY_SEGMENT_NAME_SOURCE, URL_TEMPLATE } from '@sentry/conventions/attributes';
import type { Span } from '@sentry/core';
import { createTransport, getActiveSpan, getRootSpan, setCurrentClient, spanToJSON } from '@sentry/core';
import { render } from '@testing-library/react';
import * as React from 'react';
import { createBrowserRouter, createMemoryRouter, matchRoutes, MemoryRouter, Route, Routes } from 'react-router';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { BrowserClient, browserTracingIntegration } from '../src';
import { wrapCreateBrowserRouter, wrapCreateMemoryRouter, wrapReactRouterRouting } from '../src/reactrouter.compat';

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

const routes = [
  { path: '/', element: <div>Home</div> },
  { path: '/about', element: <div>About</div> },
  { path: '/users/:id', element: <div>User</div> },
];

function activeRootSpan(): Span {
  return getRootSpan(getActiveSpan() as Span);
}

// Browser tracing instruments the history once per page, so all tests
// share one client.
describe('router wrappers with matchRoutes and plain browser tracing', () => {
  let pageloadSpan: Span;
  let router: ReturnType<typeof createBrowserRouter>;

  beforeAll(() => {
    window.history.replaceState({}, '', '/users/5');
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
    router = wrapCreateBrowserRouter(createBrowserRouter, { matchRoutes })(routes);
  });

  afterAll(() => {
    router.dispose();
  });

  it('names the page load span by the route', () => {
    expect(spanToJSON(pageloadSpan)).toMatchObject({
      name: '/users/:id',
      attributes: {
        [SENTRY_OP]: 'pageload',
        [SENTRY_ORIGIN]: 'auto.pageload.browser',
        [SENTRY_SEGMENT_NAME_SOURCE]: 'route',
        [URL_TEMPLATE]: '/users/:id',
      },
    });
  });

  it('names the navigation span that browser tracing starts by the route', async () => {
    await router.navigate('/users/7');

    const span = activeRootSpan();
    expect(span).not.toBe(pageloadSpan);
    expect(spanToJSON(span)).toMatchObject({
      name: '/users/:id',
      attributes: {
        [SENTRY_OP]: 'navigation',
        [SENTRY_ORIGIN]: 'auto.navigation.browser',
        [SENTRY_SEGMENT_NAME_SOURCE]: 'route',
        [URL_TEMPLATE]: '/users/:id',
      },
    });
  });

  it('names the navigation span of a back navigation by the route', async () => {
    await router.navigate('/about');
    const aboutSpan = activeRootSpan();
    expect(spanToJSON(aboutSpan).name).toBe('/about');

    await router.navigate(-1);
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/users/7'));

    const span = activeRootSpan();
    expect(span).not.toBe(aboutSpan);
    expect(spanToJSON(span)).toMatchObject({
      name: '/users/:id',
      attributes: { [SENTRY_OP]: 'navigation', [SENTRY_SEGMENT_NAME_SOURCE]: 'route' },
    });
  });

  it('starts no span of its own', () => {
    expect(mockStartBrowserTracingPageLoadSpan).not.toHaveBeenCalled();
    expect(mockStartBrowserTracingNavigationSpan).not.toHaveBeenCalled();
  });

  it('stores no config that the <Routes> wrapper would read', () => {
    const SentryRoutes = wrapReactRouterRouting(Routes);

    const { getByText } = render(
      <MemoryRouter initialEntries={['/']}>
        <SentryRoutes>
          <Route path="/" element={<div>Routes home</div>} />
        </SentryRoutes>
      </MemoryRouter>,
    );

    expect(getByText('Routes home')).toBeDefined();
  });

  it('leaves a router without matchRoutes unchanged', async () => {
    const plain = wrapCreateBrowserRouter(createBrowserRouter)(routes);
    await plain.navigate('/users/9');

    expect(spanToJSON(activeRootSpan())).toMatchObject({
      name: 'Navigation',
      attributes: { [SENTRY_SEGMENT_NAME_SOURCE]: 'url' },
    });
    plain.dispose();
  });

  it('names only the page load span for a memory router', async () => {
    const before = activeRootSpan();
    const memory = wrapCreateMemoryRouter(createMemoryRouter, { matchRoutes })(routes, {
      initialEntries: ['/users/1'],
    });
    expect(spanToJSON(before).name).toBe('/users/:id');

    await memory.navigate('/about');
    expect(activeRootSpan()).toBe(before);
    expect(spanToJSON(before).name).toBe('/users/:id');
  });
});
