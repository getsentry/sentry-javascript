import type { IntegrationFn, MonitorConfig } from '@sentry/core';
import { defineIntegration } from '@sentry/core';
import { CHANNELS } from '../orchestrion/channels';
import { cronModuleNames } from '../orchestrion/config/cron';
import { invokeOrchestrionInstrumentation } from '../orchestrion/instrumentation';
import type { AnyFn, ScheduleChange } from '../utils/cronMonitoring';
import {
  cronExpressionToMonitorConfigOrSkipReason,
  shouldMonitorJob,
  subscribeToJobCreation,
  subscribeToScheduleChange,
  updateMonitorConfig,
  wrapScheduledJob,
} from '../utils/cronMonitoring';
import { claimMonitorSlug, configOrLogSkip } from '../utils/cronMonitorSlug';

const INTEGRATION_NAME = 'CronJob' as const;

export interface CronJobIntegrationOptions {
  /** Job names not to monitor. Strings must match the name exactly. */
  excludeJobs?: Array<string | RegExp>;
}

const _cronJobIntegration = ((options: CronJobIntegrationOptions = {}) => {
  return {
    name: INTEGRATION_NAME,
    setup(client) {
      invokeOrchestrionInstrumentation(client, cronModuleNames, subscribe, [options], {
        requiresTracingChannelBinding: false,
      });
    },
  };
}) satisfies IntegrationFn;

/**
 * Sends Crons check-ins for every `CronJob` of the `cron` package (4.3+) that has a `name`.
 * The monitor slug is the job name. Jobs without a name, one-off jobs, and jobs with a schedule Crons can't express
 * are not monitored.
 */
export const cronJobIntegration = /* @__PURE__ */ defineIntegration(_cronJobIntegration);

function subscribe(options: CronJobIntegrationOptions): void {
  subscribeToJobCreation(CHANNELS.CRON_JOB_CONSTRUCTOR, INTEGRATION_NAME, args => wrapJob(args, options));
  subscribeToScheduleChange(CHANNELS.CRON_JOB_SET_TIME, INTEGRATION_NAME, onSetTime);
}

/** Sets the new time's config after `job.setTime(cronTime)`. Without one, the job doesn't check in. */
export function onSetTime({ arguments: [cronTime], self }: ScheduleChange): void {
  const job = self as { cronTime?: unknown; name?: unknown; _callbacks?: unknown[] } | undefined;
  // `setTime` throws and keeps the old time when it isn't given a `CronTime`.
  if (!job || job.cronTime !== cronTime) {
    return;
  }
  const { source, timeZone, utcOffset } = cronTime as { source?: unknown; timeZone?: unknown; utcOffset?: unknown };
  const config = getMonitorConfigOrSkipReason(source, timeZone, utcOffset);
  const monitorConfig = typeof config === 'string' ? undefined : config;
  const updated = (job._callbacks || []).filter(callback => updateMonitorConfig(callback, monitorConfig));
  if (updated.length) {
    configOrLogSkip(INTEGRATION_NAME, String(job.name), config);
  }
}

// `new CronJob(cronTime, onTick, onComplete, start, timeZone, context, runOnInit, utcOffset, ..., name)`
export function wrapJob(args: unknown[], options: CronJobIntegrationOptions): void {
  const [cronTime, onTick, , , timeZone] = args;
  const utcOffset = args[7];
  const name = args[11];
  if (typeof cronTime !== 'string' || !shouldMonitorJob(name, onTick, options.excludeJobs)) {
    return;
  }
  const claim = claimMonitorSlug(name, onTick, `job ${JSON.stringify(name)}`, INTEGRATION_NAME, 'excludeJobs');
  const config = getMonitorConfigOrSkipReason(cronTime, timeZone, utcOffset);
  const monitorConfig = configOrLogSkip(INTEGRATION_NAME, name, config);
  args[1] = wrapScheduledJob(onTick as AnyFn, name, monitorConfig, 'auto.function.cron', claim);
}

function getMonitorConfigOrSkipReason(source: unknown, timeZone: unknown, utcOffset: unknown): MonitorConfig | string {
  if (typeof source !== 'string') {
    return 'its cronTime is not a cron expression';
  }
  if (utcOffset != null) {
    return 'it sets a utcOffset, which Sentry has no time zone for';
  }
  return cronExpressionToMonitorConfigOrSkipReason(source, timeZone, 'cron');
}
