import type { browserTracingIntegration } from '@sentry/browser';
import type { Integration } from '@sentry/core';
import { defineIntegration } from '@sentry/core';
import type { ReactRouterOptions } from './reactrouter-compat-utils';
import {
  createReactRouterV6CompatibleTracingIntegration,
  createV6CompatibleWithSentryReactRouterRouting,
  createV6CompatibleWrapCreateBrowserRouter,
  createV6CompatibleWrapCreateMemoryRouter,
  createV6CompatibleWrapUseRoutes,
  REACT_ROUTER_LIBRARY_OPTIONS,
} from './reactrouter-compat-utils';
import type { CreateRouterFunction, Router, RouterState, UseRoutes } from './types';

function _reactRouterBrowserTracingIntegration(
  options: Parameters<typeof browserTracingIntegration>[0] & ReactRouterOptions,
): Integration {
  return createReactRouterV6CompatibleTracingIntegration(options, '');
}

/**
 * A browser tracing integration that uses React Router to instrument navigations.
 * Expects `useEffect`, `useLocation`, `useNavigationType`, `createRoutesFromChildren` and `matchRoutes` to be passed as options.
 *
 * Works with React Router v6+.
 */
export const reactRouterBrowserTracingIntegration: typeof _reactRouterBrowserTracingIntegration = defineIntegration(
  _reactRouterBrowserTracingIntegration,
  { libraryOptions: REACT_ROUTER_LIBRARY_OPTIONS },
);

/**
 * A higher-order component that adds Sentry routing instrumentation to a React Router Route component.
 * This is used to automatically capture route changes as transactions.
 *
 * Works with React Router v6+.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function wrapReactRouterRouting<P extends Record<string, any>, R extends React.FC<P>>(routes: R): R {
  return createV6CompatibleWithSentryReactRouterRouting<P, R>(routes, '');
}

/**
 * A wrapper function that adds Sentry routing instrumentation to a React Router createBrowserRouter function.
 * This is used to automatically capture route changes as transactions when using the createBrowserRouter API.
 *
 * Works with React Router v6+.
 */
export function wrapCreateBrowserRouter<
  TState extends RouterState = RouterState,
  TRouter extends Router<TState> = Router<TState>,
>(createRouterFunction: CreateRouterFunction<TState, TRouter>): CreateRouterFunction<TState, TRouter> {
  return createV6CompatibleWrapCreateBrowserRouter(createRouterFunction, '');
}

/**
 * A wrapper function that adds Sentry routing instrumentation to a React Router createMemoryRouter function.
 * This is used to automatically capture route changes as transactions when using the createMemoryRouter API.
 * The difference between createBrowserRouter and createMemoryRouter is that with createMemoryRouter,
 * optional `initialEntries` are also taken into account.
 *
 * Works with React Router v6+.
 */
export function wrapCreateMemoryRouter<
  TState extends RouterState = RouterState,
  TRouter extends Router<TState> = Router<TState>,
>(createMemoryRouterFunction: CreateRouterFunction<TState, TRouter>): CreateRouterFunction<TState, TRouter> {
  return createV6CompatibleWrapCreateMemoryRouter(createMemoryRouterFunction, '');
}

/**
 * Like {@link wrapCreateBrowserRouter}, but the navigation spans name the React Router version of the integration
 * that `Sentry.init` set up, as its pageload spans do. Build-time auto-instrumentation emits calls of it.
 * Not part of the public API.
 */
export function _INTERNAL_wrapCreateBrowserRouter<
  TState extends RouterState = RouterState,
  TRouter extends Router<TState> = Router<TState>,
>(createRouterFunction: CreateRouterFunction<TState, TRouter>): CreateRouterFunction<TState, TRouter> {
  return createV6CompatibleWrapCreateBrowserRouter(createRouterFunction, 'integration');
}

/**
 * Like {@link wrapCreateMemoryRouter}, but the navigation spans name the React Router version of the integration
 * that `Sentry.init` set up, as its pageload spans do. Build-time auto-instrumentation emits calls of it.
 * Not part of the public API.
 */
export function _INTERNAL_wrapCreateMemoryRouter<
  TState extends RouterState = RouterState,
  TRouter extends Router<TState> = Router<TState>,
>(createMemoryRouterFunction: CreateRouterFunction<TState, TRouter>): CreateRouterFunction<TState, TRouter> {
  return createV6CompatibleWrapCreateMemoryRouter(createMemoryRouterFunction, 'integration');
}

/**
 * A wrapper function that adds Sentry routing instrumentation to a React Router useRoutes hook.
 * This is used to automatically capture route changes as transactions when using the useRoutes hook.
 *
 * Works with React Router v6+.
 */
export function wrapUseRoutes(origUseRoutes: UseRoutes): UseRoutes {
  return createV6CompatibleWrapUseRoutes(origUseRoutes, '');
}
