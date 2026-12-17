import { debug } from '@sentry/core';
import { DEBUG_BUILD } from '../../debug-build';

// Each Sentry monitor slug, mapped to the one job scheduler that uses it, or to `null` once two do.
const sentrySlugOwners = new Map<string, { key: string; label: string } | null>();
const MAX_SENTRY_SLUGS = 1000;

/**
 * Whether another job scheduler this process has seen gets the same monitor in Sentry. `key` identifies the scheduler,
 * since different queues and scheduler ids can join to the same slug. Two schedulers that share a monitor would
 * overwrite each other's schedule and check-ins, so neither is monitored.
 */
export function sharesSentrySlug(monitorSlug: string, key: string, label: string, integrationName: string): boolean {
  const sentrySlug = toSentrySlug(monitorSlug);
  const owner = sentrySlugOwners.get(sentrySlug);
  if (owner === undefined) {
    if (sentrySlugOwners.size < MAX_SENTRY_SLUGS) {
      sentrySlugOwners.set(sentrySlug, { key, label });
    }
    return false;
  }
  if (owner?.key === key) {
    return false;
  }
  if (owner !== null) {
    sentrySlugOwners.set(sentrySlug, null);
    DEBUG_BUILD &&
      debug.warn(
        `[${integrationName}] Not monitoring ${owner.label} and ${label}: both use the Sentry monitor ${sentrySlug}. If that monitor exists, it reports missed check-ins until you give one scheduler a different id or exclude one with excludeJobs.`,
      );
  }
  return true;
}

/** Forgets the slugs seen so far. Only for tests. */
export function _INTERNAL_resetSentrySlugOwners(): void {
  sentrySlugOwners.clear();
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
