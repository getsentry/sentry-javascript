import { getCombinedScopeData, getCurrentScope, getIsolationScope } from '@sentry/core';
import { WINDOW } from './types';

/**
 * Get the transaction name that an event captured right now would get from the scopes, or the pathname of the page if
 * there is none.
 */
export function getTransactionNameOrLocation(): string | undefined {
  return getCombinedScopeData(getIsolationScope(), getCurrentScope()).transactionName || WINDOW.location?.pathname;
}
