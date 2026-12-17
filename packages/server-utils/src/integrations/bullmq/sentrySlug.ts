import { debug } from '@sentry/core';
import { DEBUG_BUILD } from '../../debug-build';

// The slug each monitor in Sentry gets, mapped to the one slug that uses it, or to `null` once two do.
const sentrySlugOwners = new Map<string, string | null>();
const MAX_SENTRY_SLUGS = 1000;

/**
 * Whether another slug this process has seen gets the same monitor in Sentry. Two schedulers that share a monitor
 * would overwrite each other's schedule and check-ins, so neither is monitored.
 */
export function sharesSentrySlug(monitorSlug: string, integrationName: string): boolean {
  const sentrySlug = toSentrySlug(monitorSlug);
  const owner = sentrySlugOwners.get(sentrySlug);
  if (owner === undefined) {
    if (sentrySlugOwners.size < MAX_SENTRY_SLUGS) {
      sentrySlugOwners.set(sentrySlug, monitorSlug);
    }
    return false;
  }
  if (owner === monitorSlug) {
    return false;
  }
  if (owner !== null) {
    sentrySlugOwners.set(sentrySlug, null);
    DEBUG_BUILD &&
      debug.warn(
        `[${integrationName}] Not monitoring ${owner} and ${monitorSlug}: both use the Sentry monitor ${sentrySlug}. Give one scheduler a different id.`,
      );
  }
  return true;
}

/** The slug Sentry gives a monitor: the first 50 characters, slugified like Django's `slugify`. */
export function toSentrySlug(monitorSlug: string): string {
  return monitorSlug
    .slice(0, 50)
    .normalize('NFKD')
    .replace(/[\u0080-\uffff]/g, '')
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .replace(/[-\s]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 50)
    .replace(/^-+|-+$/g, '');
}
