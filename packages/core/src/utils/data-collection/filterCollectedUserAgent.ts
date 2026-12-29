import type { Client } from '../../client';
import { getClient } from '../../currentScopes';
import { filterKeyValueData } from './filterKeyValueData';

/**
 * Applies `dataCollection.httpHeaders.request` to a user agent that the SDK collected from a request, for use as
 * `user_agent.original`. Returns `undefined` when request headers must not be collected.
 */
export function filterCollectedUserAgent<T extends string | string[] | number>(
  userAgent: T | undefined,
  client?: Client,
): T | string | undefined {
  if (!userAgent) {
    return undefined;
  }
  const behavior = (client ?? getClient())?.getDataCollectionOptions().httpHeaders.request ?? true;
  return filterKeyValueData({ 'user-agent': userAgent }, behavior)['user-agent'];
}
