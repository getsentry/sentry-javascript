import { getCombinedScopeData, getCurrentScope, getIsolationScope } from '@sentry/core';

/**
 * Get the transaction name that an event captured right now would get from the scopes.
 */
export function getTransactionName(): string | undefined {
  return getCombinedScopeData(getIsolationScope(), getCurrentScope()).transactionName;
}
