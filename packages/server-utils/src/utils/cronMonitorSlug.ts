import { debug } from '@sentry/core';
import { DEBUG_BUILD } from '../debug-build';

const MAX_SLUGS = 1000;
const slugKeys = new Map<string, string>();
const warnedKeys = new Set<string>();

/**
 * Whether check-ins for `monitorSlug` go to a monitor of its own. Sentry makes a new monitor for every check-in whose
 * slug it turns into an empty one, and sends jobs whose slugs it turns into the same one to the same monitor.
 * `key` tells jobs apart, so the same job can ask again.
 */
export function isMonitorSlugUsable(monitorSlug: string, key: string = monitorSlug): boolean {
  const sentrySlug = toSentrySlug(monitorSlug);
  const owner = sentrySlug ? slugKeys.get(sentrySlug) : undefined;
  if (sentrySlug && (owner === undefined || owner === key)) {
    if (owner === undefined && slugKeys.size < MAX_SLUGS) {
      slugKeys.set(sentrySlug, key);
    }
    return true;
  }

  if (DEBUG_BUILD && !warnedKeys.has(key) && warnedKeys.size < MAX_SLUGS) {
    warnedKeys.add(key);
    debug.warn(
      sentrySlug
        ? `[Cron] Not monitoring ${monitorSlug}: another job already uses its Sentry monitor ${sentrySlug}.`
        : `[Cron] Not monitoring ${monitorSlug}: Sentry can't make a monitor slug from it.`,
    );
  }
  return false;
}

// Relay and Sentry cut the slug to 50 characters and slugify it like Django.
function toSentrySlug(monitorSlug: string): string {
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
