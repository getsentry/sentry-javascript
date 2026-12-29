import type { NitroH3Event } from './nitroTypes';

export const INTEGRATION_NAME = 'Nitro' as const;
export const SCHEDULED_TASKS_INTEGRATION_NAME = 'NitroScheduledTasks' as const;

interface H3HTTPError extends Error {
  status: number;
  cause?: unknown;
  unhandled?: boolean;
}

// Same check as h3's `HTTPError.isError`, so we don't depend on h3.
export function isH3HTTPError(error: unknown): error is H3HTTPError {
  return error instanceof Error && error.name === 'HTTPError' && (error as H3HTTPError).status > 99;
}

/**
 * Skips `HTTPError`s with a 3xx or 4xx status that the app throws.
 *
 * h3 wraps a thrown error that is not an `HTTPError`, copies its status and sets `unhandled: true`.
 * So a 401 from an upstream API is still sent.
 */
export function defaultShouldHandleError(error: unknown): boolean {
  return !(isH3HTTPError(error) && !error.unhandled && error.status >= 300 && error.status < 500);
}

/**
 * Extracts the parameterized route pattern from the h3 event context.
 */
export function getParameterizedRoute(event: Pick<NitroH3Event, 'context'>): string | undefined {
  const matchedRoute = event.context?.matchedRoute;
  if (!matchedRoute) {
    return undefined;
  }

  const routePath = matchedRoute.route;

  // Skip catch-all routes as they're not useful for transaction grouping
  if (!routePath || routePath === '/**') {
    return undefined;
  }

  return routePath;
}
