/* oxlint-disable max-lines */
import { createHash } from 'node:crypto';
import type { InProgressCheckIn, IntegrationFn, MonitorConfig } from '@sentry/core';
import {
  captureCheckIn,
  captureException,
  debug,
  defineIntegration,
  getActiveSpan,
  getClient,
  getCurrentScope,
  startNewTrace,
  stringMatchesSomePattern,
  timestampInSeconds,
} from '@sentry/core';
import { DEBUG_BUILD } from '../../debug-build';
import { CHANNELS } from '../../orchestrion/channels';
import { bullmqModuleNames } from '../../orchestrion/config/bullmq';
import { invokeOrchestrionInstrumentation } from '../../orchestrion/instrumentation';
import { cronExpressionToMonitorConfig } from '../../utils/cronMonitoring';
import * as diagnosticsChannel from '../../utils/diagnosticsChannel';
import { BullMQTelemetry } from './index';
import { _INTERNAL_resetSentrySlugOwners, sharesSentrySlug, toSentrySlug } from './sentrySlug';

const INTEGRATION_NAME = 'BullMQJobScheduler' as const;

export interface BullMQJobSchedulerIntegrationOptions {
  /** Job scheduler ids not to monitor. Strings must match the id exactly. */
  excludeJobs?: Array<string | RegExp>;
}

const _bullmqJobSchedulerIntegration = ((options: BullMQJobSchedulerIntegrationOptions = {}) => {
  return {
    name: INTEGRATION_NAME,
    setup(client) {
      invokeOrchestrionInstrumentation(client, bullmqModuleNames, subscribe, [options], {
        requiresTracingChannelBinding: false,
      });
    },
  };
}) satisfies IntegrationFn;

/**
 * Sends Crons check-ins for the jobs a BullMQ 5.16 to 6.x worker runs from job schedulers, with `<queue>-<job scheduler id>`
 * as the monitor slug. Schedulers that end or whose schedule Crons can't express are not monitored.
 */
export const bullmqJobSchedulerIntegration = /* @__PURE__ */ defineIntegration(_bullmqJobSchedulerIntegration);

type BullMQMajor = 5 | 6;

function subscribe(options: BullMQJobSchedulerIntegrationOptions): void {
  const channels = [
    [CHANNELS.BULLMQ_WORKER_CONSTRUCTOR, 5],
    [CHANNELS.BULLMQ_6_WORKER_CONSTRUCTOR, 6],
  ] as const;
  for (const [channel, major] of channels) {
    diagnosticsChannel.tracingChannel(channel).end.subscribe(message => {
      try {
        instrumentWorker((message as { self?: unknown }).self, options, major);
      } catch (e) {
        DEBUG_BUILD && debug.error(`[${INTEGRATION_NAME}] Failed to set up the cron monitor:`, e);
      }
    });
  }
}

interface BullMQRepeatOptions {
  pattern?: unknown;
  every?: unknown;
  tz?: unknown;
  utc?: unknown;
  nthDayOfWeek?: unknown;
  limit?: unknown;
  endDate?: unknown;
  key?: unknown;
  jobId?: unknown;
}

interface BullMQJob {
  id?: unknown;
  name?: unknown;
  queueQualifiedName?: unknown;
  timestamp?: unknown;
  repeatJobKey?: unknown;
  attemptsStarted?: unknown;
  attemptsMade?: unknown;
  finishedOn?: unknown;
  opts?: { repeat?: BullMQRepeatOptions };
}

interface BullMQWorker {
  name?: unknown;
  processFn?: (job: BullMQJob, ...args: unknown[]) => unknown;
  opts?: { settings?: { repeatStrategy?: unknown; repeatKeyHashAlgorithm?: unknown }; telemetry?: unknown };
  on?: (event: string, listener: (job?: BullMQJob, error?: unknown) => void) => unknown;
}

interface Monitor {
  monitorSlug: string;
  checkInId: string;
  config: MonitorConfig;
}

interface WorkerSettings {
  major: BullMQMajor;
  hasCustomRepeatStrategy: boolean;
  repeatKeyHashAlgorithm: string;
  exclude: Array<string | RegExp> | undefined;
}

const instrumentedWorkers = new WeakSet<object>();
const loggedSkips = new Set<string>();
const MAX_LOGGED_SKIPS = 100;

// `captureCheckIn` keeps a given `checkInId` for `in_progress` check-ins too.
type InProgressCheckInWithId = InProgressCheckIn & { checkInId: string };

/** Sends check-ins for the jobs a new BullMQ worker runs from job schedulers. */
export function instrumentWorker(
  worker: unknown,
  options: BullMQJobSchedulerIntegrationOptions,
  major: BullMQMajor,
): void {
  const target = worker as BullMQWorker | undefined;
  const queueName = target?.name;
  const processFn = target?.processFn;
  if (
    !target ||
    instrumentedWorkers.has(target) ||
    typeof processFn !== 'function' ||
    typeof queueName !== 'string' ||
    typeof target.on !== 'function'
  ) {
    return;
  }
  instrumentedWorkers.add(target);
  const settings = target.opts?.settings;
  const workerSettings: WorkerSettings = {
    major,
    hasCustomRepeatStrategy: !!settings?.repeatStrategy,
    repeatKeyHashAlgorithm:
      typeof settings?.repeatKeyHashAlgorithm === 'string' ? settings.repeatKeyHashAlgorithm : 'md5',
    exclude: options.excludeJobs,
  };
  const monitorFor = (job: BullMQJob | undefined): Monitor | undefined => getMonitor(job, queueName, workerSettings);

  const startTimes = new WeakMap<object, number>();
  // Closes the check-in a run opened, even if its slug has since turned out to be shared.
  const openMonitors = new WeakMap<object, Monitor>();

  // BullMQTelemetry captures the errors of every attempt.
  const capturesErrors = !(target.opts?.telemetry instanceof BullMQTelemetry);

  // Sentry keeps the trace of the `in_progress` check-in. BullMQ emits `active` before the job's trace starts,
  // often inside the previous job's, so send it from the processor instead.
  target.processFn = function (this: unknown, job: BullMQJob, ...args: unknown[]): unknown {
    const run = (): unknown => processFn.call(this, job, ...args);
    let monitor: Monitor | undefined;
    try {
      monitor = monitorFor(job);
    } catch (e) {
      DEBUG_BUILD && debug.error(`[${INTEGRATION_NAME}] Failed to send check-in:`, e);
    }
    if (!job || !monitor) {
      return run();
    }
    openMonitors.set(job, monitor);
    const { monitorSlug, checkInId, config } = monitor;
    return withRunTrace(checkInId, () => {
      try {
        // Retries and reruns of stalled jobs, which may run on other workers, close the first attempt's check-in.
        // Another `in_progress` would reset its duration and count against Sentry's check-in rate limit.
        if (isFirstAttempt(job)) {
          captureCheckIn({ monitorSlug, status: 'in_progress', checkInId } as InProgressCheckInWithId, config);
          startTimes.set(job, timestampInSeconds());
        }
      } catch (e) {
        DEBUG_BUILD && debug.error(`[${INTEGRATION_NAME}] Failed to send check-in:`, e);
      }
      return run();
    });
  };

  const finish =
    (status: 'ok' | 'error') =>
    (job?: BullMQJob, error?: unknown): void => {
      try {
        // BullMQ emits `failed` for every attempt, and only sets `finishedOn` once it stops retrying.
        if (!job || (status === 'error' && !job.finishedOn)) {
          return;
        }
        const monitor = openMonitors.get(job) || monitorFor(job);
        if (!monitor) {
          return;
        }
        const { monitorSlug, checkInId, config } = monitor;
        const start = startTimes.get(job);
        // Retries have no start time, so Sentry measures the duration from the run's `in_progress` check-in.
        const duration = start === undefined ? undefined : timestampInSeconds() - start;
        withRunTrace(checkInId, () => {
          if (status === 'error' && capturesErrors) {
            captureException(error, { mechanism: { handled: false, type: 'auto.function.bullmq' } });
          }
          // BullMQ fails some jobs, such as ones that started too often, without running the processor, so send the
          // config in case the check-in doesn't exist yet.
          captureCheckIn({ monitorSlug, status, checkInId, ...(duration !== undefined && { duration }) }, config);
        });
      } catch (e) {
        DEBUG_BUILD && debug.error(`[${INTEGRATION_NAME}] Failed to send check-in:`, e);
      }
    };
  target.on('completed', finish('ok'));
  target.on('failed', finish('error'));
}

function getMonitor(job: BullMQJob | undefined, queueName: string, settings: WorkerSettings): Monitor | undefined {
  const schedulerId = job?.repeatJobKey;
  if (
    !job ||
    typeof schedulerId !== 'string' ||
    !schedulerId ||
    stringMatchesSomePattern(schedulerId, settings.exclude, true)
  ) {
    return undefined;
  }
  // Scheduler ids are only unique within a queue.
  const monitorSlug = `${queueName}-${schedulerId}`;
  const config = getConfigOrSkipReason(job, schedulerId, monitorSlug, settings);
  if (typeof config === 'string') {
    DEBUG_BUILD && logSkip(monitorSlug, config);
    return undefined;
  }
  const queue = typeof job.queueQualifiedName === 'string' ? job.queueQualifiedName : queueName;
  const label = `job scheduler ${JSON.stringify(schedulerId)} in queue ${JSON.stringify(queueName)}`;
  if (sharesSentrySlug(monitorSlug, JSON.stringify([queue, schedulerId]), label, INTEGRATION_NAME)) {
    return undefined;
  }
  return { monitorSlug, checkInId: getCheckInId(job), config };
}

function getConfigOrSkipReason(
  job: BullMQJob,
  schedulerId: string,
  monitorSlug: string,
  settings: WorkerSettings,
): MonitorConfig | string {
  // Sentry gives a check-in with an empty slug a new monitor with a random slug every time.
  if (!toSentrySlug(monitorSlug)) {
    return 'Sentry would make an empty monitor slug from it, since it keeps only ASCII letters, numbers, - and _';
  }
  if (isLegacyRepeatableJob(job, schedulerId, settings.repeatKeyHashAlgorithm)) {
    return "it's a repeatable job added with queue.add, not a job scheduler";
  }
  return getMonitorConfig(job.opts?.repeat, settings);
}

/** Forgets the logged skips and the slugs seen so far. Only for tests. */
export function _INTERNAL_resetBullMQJobSchedulerState(): void {
  loggedSkips.clear();
  _INTERNAL_resetSentrySlugOwners();
}

// Logs each reason once per slug. Once the set is full, new ones aren't logged.
function logSkip(monitorSlug: string, reason: string): void {
  const key = `${monitorSlug}\n${reason}`;
  if (loggedSkips.has(key) || loggedSkips.size >= MAX_LOGGED_SKIPS) {
    return;
  }
  loggedSkips.add(key);
  debug.log(`[${INTEGRATION_NAME}] Not monitoring ${monitorSlug}: ${reason}.`);
}

// Check-in ids are global in Sentry, so mix in the DSN and environment, not just the job. A `job.retry()` after the last
// attempt reuses the closed check-in, since BullMQ keeps nothing per run that it changes.
function getCheckInId(job: BullMQJob): string {
  const options = getClient()?.getOptions();
  return createHash('sha256')
    .update(JSON.stringify([options?.dsn, options?.environment, job.queueQualifiedName, job.id, job.timestamp]))
    .digest('hex')
    .slice(0, 32);
}

/**
 * Runs `callback` in the run's own trace if no span is active, as when the worker has no BullMQTelemetry. Every attempt
 * of a run, on any worker, gets the same trace, so its check-ins and error are on one trace.
 */
function withRunTrace<T>(checkInId: string, callback: () => T): T {
  if (getActiveSpan()) {
    return callback();
  }
  return startNewTrace(() => {
    const hash = createHash('sha256').update(`trace:${checkInId}`).digest('hex');
    getCurrentScope().setPropagationContext({
      traceId: hash.slice(0, 32),
      sampleRand: parseInt(hash.slice(32, 45), 16) / 2 ** 52,
    });
    return callback();
  });
}

function isFirstAttempt(job: BullMQJob): boolean {
  return !job.attemptsMade && (typeof job.attemptsStarted !== 'number' || job.attemptsStarted <= 1);
}

// The queue's `repeatKeyHashAlgorithm` isn't reachable from a worker, so also try the common ones.
const LEGACY_KEY_HASH_ALGORITHMS = ['md5', 'sha1', 'sha256', 'sha512'];

// BullMQ 5 keys repeatable jobs from `queue.add` by `repeat.key`, or by their name and repeat options or a hash of them.
// Job schedulers don't take a `key`.
function isLegacyRepeatableJob(job: BullMQJob, id: string, hashAlgorithm: string): boolean {
  const repeat = job.opts?.repeat;
  if (!repeat) {
    return false;
  }
  if (repeat.key != null) {
    return true;
  }
  const endDate = repeat.endDate ? new Date(repeat.endDate as string).getTime() : '';
  const suffix = repeat.pattern || String(repeat.every);
  const key = `${job.name}:${repeat.jobId || ''}:${endDate}:${repeat.tz || ''}:${suffix}`;
  if (id === key) {
    return true;
  }
  return (
    /^[\da-f]+$/.test(id) &&
    [hashAlgorithm, ...LEGACY_KEY_HASH_ALGORITHMS].some(
      algorithm => createHash(algorithm).update(key).digest('hex') === id,
    )
  );
}

/** The monitor config for a job scheduler's repeat options, or why it isn't monitored. */
function getMonitorConfig(repeat: BullMQRepeatOptions | undefined, settings: WorkerSettings): MonitorConfig | string {
  // Sentry's monitor has no end, so it would report every run after the last one as missed.
  if (repeat?.limit != null) {
    return 'it sets a limit, so it stops after a number of runs';
  }
  if (repeat?.endDate != null) {
    return 'it sets an endDate, so it stops';
  }

  if (typeof repeat?.every === 'number') {
    const minutes = repeat.every / 60_000;
    if (!Number.isInteger(minutes) || minutes <= 0) {
      return 'its every is not a whole number of minutes';
    }
    // Sentry counts day intervals in the monitor's time zone, which an earlier config may have set, and hours in UTC.
    if (minutes % 60 === 0) {
      return { schedule: { type: 'interval', value: minutes / 60, unit: 'hour' } };
    }
    return { schedule: { type: 'interval', value: minutes, unit: 'minute' } };
  }

  if (typeof repeat?.pattern !== 'string') {
    return 'it has no pattern or every';
  }
  if (settings.hasCustomRepeatStrategy) {
    return 'the worker has a custom repeatStrategy';
  }
  // BullMQ 6's cron-parser ignores `utc` and `nthDayOfWeek`.
  const pattern = settings.major === 6 ? repeat.pattern : withNthDayOfWeek(repeat.pattern, repeat.nthDayOfWeek);
  if (!pattern) {
    return "Sentry can't express its nthDayOfWeek";
  }
  const timezone = settings.major === 5 && repeat.utc ? 'UTC' : repeat.tz;
  const config = cronExpressionToMonitorConfig(pattern, timezone, 'cron-parser');
  if (config) {
    return config;
  }
  if (!cronExpressionToMonitorConfig(pattern, 'UTC', 'cron-parser')) {
    return `Sentry can't express its pattern ${JSON.stringify(repeat.pattern)}`;
  }
  return timezone
    ? `its tz ${JSON.stringify(timezone)} is not an IANA time zone name`
    : "Sentry can't tell the server's time zone";
}

// cron-parser 4 reads `{ pattern: '0 9 * * 1', nthDayOfWeek: 2 }` like `0 9 * * 1#2`, and applies `nthDayOfWeek` to
// any other day of week too.
function withNthDayOfWeek(pattern: string, nthDayOfWeek: unknown): string | undefined {
  if (!nthDayOfWeek) {
    return pattern;
  }
  const fields = pattern.trim().split(/\s+/);
  const dayOfWeek = fields[fields.length - 1] as string;
  if (
    (fields.length !== 5 && fields.length !== 6) ||
    !/^(?:[0-7]|[a-z]+)$/i.test(dayOfWeek) ||
    typeof nthDayOfWeek !== 'number' ||
    !Number.isInteger(nthDayOfWeek) ||
    nthDayOfWeek < 1 ||
    nthDayOfWeek > 5
  ) {
    return undefined;
  }
  fields[fields.length - 1] = `${dayOfWeek}#${nthDayOfWeek}`;
  return fields.join(' ');
}
