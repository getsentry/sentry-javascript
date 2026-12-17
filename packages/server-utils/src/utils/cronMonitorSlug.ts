import type { MonitorConfig } from '@sentry/core';
import { debug } from '@sentry/core';
import { DEBUG_BUILD } from '../debug-build';

/** Whether a job may send check-ins. `active` turns false once another job turns out to use the same monitor. */
export interface MonitorSlugClaim {
  readonly active: boolean;
}

interface SlugOwner {
  owner: unknown;
  monitorSlug: string;
  label: string;
  active: boolean;
}

const INACTIVE: MonitorSlugClaim = Object.freeze({ active: false });

const sentrySlugOwners = new Map<string, SlugOwner>();
const MAX_SENTRY_SLUGS = 1000;

const loggedSkips = new Set<string>();
const MAX_LOGGED_SKIPS = 100;

/**
 * Claims the Sentry monitor of a job, which `owner` and `monitorSlug` identify. The claim is inactive if Sentry would
 * make an empty slug from `monitorSlug`, or once another job claims the same monitor, since the two would overwrite
 * each other's schedule and check-ins.
 */
export function claimMonitorSlug(
  monitorSlug: string,
  owner: unknown,
  label: string,
  integrationName: string,
  excludeOption: string | undefined,
): MonitorSlugClaim {
  const sentrySlug = toSentrySlug(monitorSlug);
  // Sentry gives a check-in with an empty slug a new monitor with a random slug every time.
  if (!sentrySlug) {
    DEBUG_BUILD &&
      logCronSkip(
        integrationName,
        monitorSlug,
        'Sentry would make an empty monitor slug from it, since it keeps only ASCII letters, numbers, - and _',
      );
    return INACTIVE;
  }

  const existing = sentrySlugOwners.get(sentrySlug);
  if (!existing) {
    const claim = { owner, monitorSlug, label, active: true };
    if (sentrySlugOwners.size < MAX_SENTRY_SLUGS) {
      sentrySlugOwners.set(sentrySlug, claim);
    }
    return claim;
  }
  if (!existing.active || (existing.owner === owner && existing.monitorSlug === monitorSlug)) {
    return existing;
  }

  existing.active = false;
  const fix = excludeOption ? `rename one job or exclude it with ${excludeOption}` : 'rename one job';
  DEBUG_BUILD &&
    debug.warn(
      `[${integrationName}] Not monitoring ${existing.label} and ${label}: both use the Sentry monitor ${sentrySlug}. If that monitor exists, it reports missed check-ins until you ${fix}.`,
    );
  return INACTIVE;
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

/** Logs why a job isn't monitored, once per slug and reason. Once the set is full, new ones aren't logged. */
export function logCronSkip(integrationName: string, monitorSlug: string, reason: string): void {
  const key = `${integrationName}\n${monitorSlug}\n${reason}`;
  if (loggedSkips.has(key) || loggedSkips.size >= MAX_LOGGED_SKIPS) {
    return;
  }
  loggedSkips.add(key);
  debug.log(`[${integrationName}] Not monitoring ${monitorSlug}: ${reason}.`);
}

/** The monitor config, or `undefined` after logging why there is none. */
export function configOrLogSkip(
  integrationName: string,
  monitorSlug: string,
  config: MonitorConfig | string,
): MonitorConfig | undefined {
  if (typeof config === 'string') {
    DEBUG_BUILD && logCronSkip(integrationName, monitorSlug, config);
    return undefined;
  }
  return config;
}

/** Forgets the claimed slugs and logged skips. Only for tests. */
export function _INTERNAL_resetCronMonitorSlugs(): void {
  sentrySlugOwners.clear();
  loggedSkips.clear();
}
