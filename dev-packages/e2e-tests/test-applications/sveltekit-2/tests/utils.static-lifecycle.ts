import { Page } from '@playwright/test';
import { waitForTransaction } from '@sentry-internal/test-utils';

/**
 * Helper function that waits for the initial pageload to complete.
 *
 * This function
 * - loads the given route ("/" by default)
 * - waits for SvelteKit's hydration
 * - waits for the pageload transaction to be sent (doesn't assert on it though)
 *
 * Useful for tests that test outcomes of _navigations_ after an initial pageload.
 * Waiting on the pageload transaction excludes edge cases where navigations occur
 * so quickly that the pageload idle transaction is still active. This might lead
 * to cases where the routing span would be attached to the pageload transaction
 * and hence eliminates a lot of flakiness.
 *
 */
export async function waitForInitialPageload(page: Page, opts?: { route?: string; parameterizedRoute?: string }) {
  const route = opts?.route ?? '/';
  const txnName = opts?.parameterizedRoute ?? route;

  const traceHeaderPromise = page.locator('meta[name="sentry-trace"]').getAttribute('content');

  const clientPageloadTxnEventPromise = waitForTransaction('sveltekit-2', async txnEvent => {
    return (
      txnEvent?.transaction === txnName &&
      txnEvent.contexts?.trace?.op === 'pageload' &&
      txnEvent.contexts.trace.trace_id === (await traceHeaderPromise)?.split('-')[0]
    );
  });

  await Promise.all([
    page.goto(route),
    // the test app adds the "hydrated" class to the body when hydrating
    page.waitForSelector('body.hydrated'),
    // also waiting for the initial pageload txn so that later navigations don't interfere
    clientPageloadTxnEventPromise,
  ]);
}
