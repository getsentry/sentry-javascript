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
