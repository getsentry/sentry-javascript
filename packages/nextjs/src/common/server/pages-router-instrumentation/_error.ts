import { isAlreadyCaptured } from '@sentry/core';
import { flushSafelyWithTimeout, waitUntil } from '../utils/responseEnd';
import { captureUnderscoreErrorException as captureUnderscoreError } from '../../pages-router-instrumentation/_error';

/**
 * Capture the exception passed by nextjs to the `_error` page, adding context data as appropriate.
 *
 * This will not capture the exception if the status code is < 500 or if the pathname is not provided and will thus not return an event ID.
 *
 * @param contextOrProps The data passed to either `getInitialProps` or `render` by nextjs
 * @returns The Sentry event ID, or `undefined` if no event was captured
 */
export async function captureUnderscoreErrorException(
  contextOrProps: Parameters<typeof captureUnderscoreError>[0],
): Promise<string | undefined> {
  const eventId = await captureUnderscoreError(contextOrProps);

  // An error that a wrapped data fetcher captured can come back without an event ID, but still has to be sent.
  if (eventId || isAlreadyCaptured(contextOrProps.err)) {
    waitUntil(flushSafelyWithTimeout());
  }

  return eventId;
}
