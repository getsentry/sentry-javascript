import type { CollectBehavior } from '../../types/datacollection';
import { FILTERED_VALUE } from './filtering-snippets';
import { shouldFilterDataKey } from './filterKeyValueData';

/**
 * Decodes a query parameter name the way `URLSearchParams` does.
 *
 * `URLSearchParams` itself can't be used here because React Native < 0.80 ships an incomplete version without `keys()`.
 */
function decodeQueryKey(encodedKey: string): string {
  const key = encodedKey.replace(/\+/g, ' ');
  try {
    return decodeURIComponent(key);
  } catch {
    // Malformed encoding must not hide a sensitive name from the filter, so still decode the ASCII characters.
    return key.replace(/%[0-7][\da-f]/gi, char => decodeURIComponent(char));
  }
}

/**
 * Filters a single `key=value` (or bare `key`) query pair according to a `CollectBehavior`.
 *
 * The key is decoded for filtering, while the pair keeps its original encoding.
 */
export function filterQueryPair(pair: string, behavior: CollectBehavior): string {
  const separatorIndex = pair.indexOf('=');
  const encodedKey = separatorIndex === -1 ? pair : pair.slice(0, separatorIndex);
  const key = decodeQueryKey(encodedKey);

  return shouldFilterDataKey(key, behavior) ? `${encodedKey}=${FILTERED_VALUE}` : pair;
}

/**
 * Filters a query parameter string according to a `CollectBehavior`.
 *
 * Parameter names are decoded for filtering, while the original encoding, order, and duplicate keys are preserved.
 */
export function filterQueryParams(queryString: string, behavior: CollectBehavior): string | undefined {
  if (!queryString || behavior === false) {
    return undefined;
  }

  return queryString
    .split('&')
    .map(pair => filterQueryPair(pair, behavior))
    .join('&');
}
