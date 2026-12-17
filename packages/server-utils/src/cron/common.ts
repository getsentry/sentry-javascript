import type { MonitorConfig } from '@sentry/core';
import { debug, withMonitor } from '@sentry/core';
import { DEBUG_BUILD } from '../debug-build';
import type { CronDialect } from '../utils/cronMonitoring';
import { cronExpressionToMonitorConfig } from '../utils/cronMonitoring';
import type { MonitorSlugClaim } from '../utils/cronMonitorSlug';
import { claimMonitorSlug } from '../utils/cronMonitorSlug';

/**
 * The monitor config for a cron expression, or `undefined` if Sentry would read the expression differently than the
 * scheduler runs it.
 */
export function getCronMonitorConfig(
  expression: string,
  timezone: unknown,
  dialect: CronDialect,
  isReadAlike: (expression: string) => boolean = () => true,
): MonitorConfig | undefined {
  const monitorConfig = isReadAlike(expression)
    ? cronExpressionToMonitorConfig(expression, timezone, dialect)
    : undefined;
  if (!monitorConfig) {
    DEBUG_BUILD &&
      debug.warn(
        `[Cron] Can't convert "${expression}" to a Sentry schedule, sending check-ins without a monitor config.`,
      );
  }
  return monitorConfig;
}

/** Claims the monitor of a job that `Sentry.cron.instrument*` wraps. */
export function claimInstrumentedMonitorSlug(monitorSlug: string, owner: unknown): MonitorSlugClaim {
  return claimMonitorSlug(monitorSlug, owner, `job ${JSON.stringify(monitorSlug)}`, 'Cron', undefined);
}

/** Like `withMonitor`, but sends no check-ins once the job's claim on its monitor is inactive. */
export function withClaimedMonitor<T>(
  claim: MonitorSlugClaim,
  monitorSlug: string,
  callback: () => T,
  monitorConfig: MonitorConfig | undefined,
): T {
  return claim.active ? withMonitor(monitorSlug, callback, monitorConfig) : callback();
}
