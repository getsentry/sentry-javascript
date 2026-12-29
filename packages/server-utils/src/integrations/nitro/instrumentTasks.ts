import { debug, getActiveSpan, getClient, startNewTrace, withIsolationScope, withMonitor } from '@sentry/core';
import { getCronMonitorConfig } from '../../cron/common';
import { DEBUG_BUILD } from '../../debug-build';
import { isVercelCronRequestMonitored } from '../../utils/vercelCronMonitoring';
import { captureNitroTaskError } from './captureErrors';
import type { NitroTaskEvent, NitroTaskRegistry, NitroTaskSchedules } from './nitroTypes';
import { SCHEDULED_TASKS_INTEGRATION_NAME } from './utils';

/**
 * Wraps the `run` function of every registered Nitro task to capture errors it throws.
 * Scheduled runs also send Sentry Crons check-ins when nitroScheduledTasksIntegration is enabled.
 *
 * Nitro's scheduler catches task errors and only logs them, so they never reach the `error` hook.
 * A run outside a span, such as a scheduled run, gets its own isolation scope and trace, so its errors and scope data
 * are not shared with other runs or with anything else outside a request.
 */
export function instrumentNitroTasks(tasks: NitroTaskRegistry, scheduledTasks: NitroTaskSchedules = false): void {
  const schedulesByTask = new Map<string, Set<string>>();
  for (const { cron, tasks: names } of scheduledTasks || []) {
    for (const name of names) {
      const schedules = schedulesByTask.get(name) ?? new Set<string>();
      schedules.add(cron);
      schedulesByTask.set(name, schedules);
    }
  }

  for (const task of Object.values(tasks)) {
    const originalResolve = task.resolve;
    if (!originalResolve) {
      continue;
    }

    task.resolve = async () => {
      const handler = await originalResolve();
      if (typeof handler?.run !== 'function') {
        return handler;
      }

      // `resolve` returns the same cached module object on every call, so return a copy instead of wrapping `run` again.
      return {
        ...handler,
        run: (event: NitroTaskEvent) => {
          const runAndCapture = async (): Promise<unknown> => {
            try {
              return await handler.run(event);
            } catch (error) {
              await captureNitroTaskError(error, event);
              throw error;
            }
          };
          const schedules = schedulesByTask.get(event.name);
          const isScheduled = typeof event.payload.scheduledTime === 'number' || !!event.context.cloudflare;
          const run =
            isScheduled &&
            schedules?.size &&
            getClient()?.getIntegrationByName(SCHEDULED_TASKS_INTEGRATION_NAME) &&
            !isVercelCronRequestMonitored()
              ? () => {
                  const cron = schedules.size === 1 ? schedules.values().next().value : undefined;
                  if (!cron) {
                    DEBUG_BUILD &&
                      debug.warn(
                        `[Nitro] Task "${event.name}" has multiple schedules, sending check-ins without a monitor config. Create a monitor with this slug in Sentry to receive the check-ins.`,
                      );
                  }
                  return withMonitor(
                    event.name,
                    runAndCapture,
                    cron
                      ? getCronMonitorConfig(cron, undefined, 'croner', expression => {
                          // Cloudflare numbers weekdays from Sunday = 1, while Croner uses Sunday = 0.
                          return !event.context.cloudflare || !/\d/.test(expression.trim().split(/\s+/).at(-1) ?? '');
                        })
                      : undefined,
                  );
                }
              : runAndCapture;
          return getActiveSpan() ? run() : withIsolationScope(() => startNewTrace(run));
        },
      };
    };
  }
}
