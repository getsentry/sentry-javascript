import type { MonitorConfig, Span } from '@sentry/core';
import {
  _INTERNAL_safeDateNow,
  captureCheckIn,
  debug,
  getIsolationScope,
  parseStringToURLObject,
  spanToJSON,
} from '@sentry/core';
import { DEBUG_BUILD } from '../common/debug-build';
import type { VercelCronsConfig } from '../common/types';

type VercelCron = NonNullable<VercelCronsConfig>[number];

type RunningCheckIn = {
  checkInId: string;
  monitorSlug: string;
  monitorConfig: MonitorConfig;
  startTimeInSeconds: number;
};

const runningCheckIns = new WeakMap<Span, RunningCheckIn>();

/**
 * Gets the Vercel crons configuration that was injected at build time.
 */
function getVercelCronsConfig(): VercelCronsConfig {
  const globalWithCronsConfig = globalThis as typeof globalThis & {
    _sentryVercelCronsConfig?: string;
  };

  if (!globalWithCronsConfig._sentryVercelCronsConfig) {
    return undefined;
  }

  try {
    return JSON.parse(globalWithCronsConfig._sentryVercelCronsConfig) as VercelCronsConfig;
  } catch {
    DEBUG_BUILD && debug.log('[@sentry/nextjs] Failed to parse Vercel crons config');
    return undefined;
  }
}

function findCronByRequestUrl(crons: VercelCron[], requestUrl: string | undefined): VercelCron | undefined {
  const url = requestUrl ? parseStringToURLObject(requestUrl) : undefined;
  if (!url) {
    return undefined;
  }

  const pathWithQuery = `${url.pathname}${url.search}`;
  return crons.find(cron => cron.path === pathWithQuery) ?? crons.find(cron => cron.path === url.pathname);
}

/**
 * Checks if the request is a Vercel cron request and starts a check-in if it matches a configured cron.
 *
 * Matches the URL of the request, or `route` if it is given.
 */
export function maybeStartCronCheckIn(rootSpan: Span, route?: string): void {
  const vercelCronsConfig = getVercelCronsConfig();
  if (!vercelCronsConfig || runningCheckIns.has(rootSpan)) {
    return;
  }

  // The strategy here is to check if the request is a Vercel cron
  // request by checking the user agent, vercel always sets the user agent to 'vercel-cron/1.0'

  const normalizedRequest = getIsolationScope().getScopeData().sdkProcessingMetadata?.normalizedRequest;
  const headers = normalizedRequest?.headers as Record<string, string | string[] | undefined> | undefined;

  if (!headers) {
    return;
  }

  const userAgent = Array.isArray(headers['user-agent']) ? headers['user-agent'][0] : headers['user-agent'];
  if (!userAgent?.includes('vercel-cron')) {
    return;
  }

  const matchedCron = route
    ? vercelCronsConfig.find(cron => cron.path === route)
    : findCronByRequestUrl(vercelCronsConfig, normalizedRequest?.url);
  if (!matchedCron?.path || !matchedCron.schedule) {
    return;
  }

  // Use raw path as monitor slug to match legacy wrapApiHandlerWithSentryVercelCrons behavior,
  // so migration from automaticVercelMonitors to vercelCronsMonitoring keeps the same monitors.
  const monitorSlug = matchedCron.path;
  const monitorConfig: MonitorConfig = {
    maxRuntime: 60 * 12,
    schedule: { type: 'crontab', value: matchedCron.schedule },
  };
  const startTimeInSeconds = _INTERNAL_safeDateNow() / 1000;

  const checkInId = captureCheckIn({ monitorSlug, status: 'in_progress' }, monitorConfig);

  DEBUG_BUILD && debug.log(`[Cron] Started check-in for "${monitorSlug}" with ID "${checkInId}"`);

  runningCheckIns.set(rootSpan, { checkInId, monitorSlug, monitorConfig, startTimeInSeconds });
}

/**
 * Completes a Vercel cron check-in when a span ends.
 * Should be called from the spanEnd event handler.
 */
export function maybeCompleteCronCheckIn(span: Span): void {
  const checkIn = runningCheckIns.get(span);
  if (!checkIn) {
    return;
  }

  runningCheckIns.delete(span);

  const { checkInId, monitorSlug, monitorConfig, startTimeInSeconds } = checkIn;
  const spanStatus = spanToJSON(span).status;
  // Span status is 'ok' for success, undefined for unset, or an error message like 'internal_error'
  const status = spanStatus && spanStatus !== 'ok' ? 'error' : 'ok';

  // Include monitor_config for upsert in case the in_progress check-in was lost
  captureCheckIn(
    { checkInId, monitorSlug, status, duration: _INTERNAL_safeDateNow() / 1000 - startTimeInSeconds },
    monitorConfig,
  );

  DEBUG_BUILD && debug.log(`[Cron] Completed check-in for "${monitorSlug}" with status "${status}"`);
}
