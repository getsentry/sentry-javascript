import { getActiveSpan, startNewTrace, withIsolationScope, withMonitor } from '@sentry/core';
import { isVercelCronRequestMonitored } from '../vercel-crons';
import { captureNitroTaskError } from './captureErrors';
import type { NitroTaskEvent, NitroTaskRegistry, NitroTaskSchedules } from './nitroTypes';

/**
 * Wraps the `run` function of every registered Nitro task to capture errors it throws.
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
          const cron = schedules?.size === 1 ? schedules.values().next().value : undefined;
          const run =
            isScheduled && schedules?.size && !isVercelCronRequestMonitored()
              ? () =>
                  withMonitor(
                    event.name,
                    runAndCapture,
                    cron ? { schedule: { type: 'crontab', value: cron } } : undefined,
                  )
              : runAndCapture;
          return getActiveSpan() ? run() : withIsolationScope(() => startNewTrace(run));
        },
      };
    };
  }
}
