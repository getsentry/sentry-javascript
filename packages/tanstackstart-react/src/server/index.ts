// import/export got a false positive, and affects most of our index barrel files
// can be removed once following issue is fixed: https://github.com/import-js/eslint-plugin-import/issues/703
/* eslint-disable import/export */
import type { Integration, DefinedIntegration, IntegrationFn } from '@sentry/core';

export * from '@sentry/node';

export { init } from './sdk';
export { wrapFetchWithSentry } from './wrapFetchWithSentry';
export { wrapMiddlewaresWithSentry } from './middleware';
export { sentryGlobalRequestMiddleware, sentryGlobalFunctionMiddleware } from './globalMiddleware';
// Prefixed because only the code the Vite plugin injects imports it.
export { addReleaseMetaTag as _INTERNAL_addReleaseMetaTag } from './releaseMetaTag';
export { createSentryTunnelRoute, registerSentryServerTunnelRoute, setTunnelRoute } from './tunnelRoute';

const _replayIntegration = ((_options?: Record<string, unknown>) => {
  return {
    name: 'Replay',
    setup() {},
  };
}) satisfies IntegrationFn;

/**
 * A no-op stub of the replay integration for the server. Router setup code is shared between client and server,
 * so this stub is needed to prevent build errors during SSR bundling.
 */
export const replayIntegration: DefinedIntegration<typeof _replayIntegration> = _replayIntegration;

const _browserTracingIntegrationFn = ((_options?: Record<string, unknown>) => {
  return {
    name: 'BrowserTracing',
    setup() {},
  };
}) satisfies IntegrationFn;

const _browserTracingIntegration: DefinedIntegration<typeof _browserTracingIntegrationFn> =
  _browserTracingIntegrationFn;

/**
 * A no-op stub of the browser tracing integration for the server. Router setup code is shared between client and server,
 * so this stub is needed to prevent build errors during SSR bundling.
 */
export function tanstackRouterBrowserTracingIntegration(
  _router: unknown,
  options?: Record<string, unknown>,
): Integration {
  return _browserTracingIntegration(options);
}

/**
 * A passthrough error boundary for the server that doesn't depend on any react. Error boundaries don't catch SSR errors
 * so they should simply be a passthrough.
 */
export const ErrorBoundary = (props: React.PropsWithChildren<unknown>): React.ReactNode => {
  if (!props.children) {
    return null;
  }

  if (typeof props.children === 'function') {
    return (props.children as () => React.ReactNode)();
  }

  return props.children;
};

/**
 * A passthrough error boundary wrapper for the server that doesn't depend on any react. Error boundaries don't catch
 * SSR errors so they should simply be a passthrough.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function withErrorBoundary<P extends Record<string, any>>(
  WrappedComponent: React.ComponentType<P>,
): React.FC<P> {
  return WrappedComponent as React.FC<P>;
}
