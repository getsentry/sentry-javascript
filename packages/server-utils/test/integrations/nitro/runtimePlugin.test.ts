import * as SentryCore from '@sentry/core';
import * as SentryCoreServer from '@sentry/core/server';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { nitroScheduledTasksIntegration } from '../../../src/integrations/nitro';
import type {
  NitroCapturedErrorContext,
  NitroTask,
  NitroTaskRegistry,
} from '../../../src/integrations/nitro/nitroTypes';
import { setupSentryNitroApp } from '../../../src/integrations/nitro/runtimePlugin';

const taskEvent = { name: 'db:cleanup', payload: {}, context: {} };

function createNitroApp() {
  type ErrorHook = (error: unknown, context: NitroCapturedErrorContext) => unknown;
  const hooks: Record<string, ErrorHook> = {};
  return {
    hooks: { hook: vi.fn((name: string, callback: ErrorHook) => (hooks[name] = callback)) },
    callHook: (name: string, error: unknown, context: NitroCapturedErrorContext) => hooks[name]?.(error, context),
  };
}

function createTasks(task: NitroTask): NitroTaskRegistry & { 'db:cleanup': { resolve: () => Promise<NitroTask> } } {
  return { 'db:cleanup': { resolve: () => Promise.resolve(task) } };
}

describe('setupSentryNitroApp', () => {
  let captureExceptionSpy: MockInstance;
  let getIntegrationByName: ReturnType<typeof vi.fn>;

  function enableCronMonitoring(): void {
    const integration = nitroScheduledTasksIntegration();
    getIntegrationByName.mockImplementation((name: string) => (name === integration.name ? integration : undefined));
  }

  beforeEach(() => {
    captureExceptionSpy = vi.spyOn(SentryCore, 'captureException').mockImplementation(() => 'id');
    vi.spyOn(SentryCoreServer, 'flushIfServerless').mockResolvedValue(undefined);
    getIntegrationByName = vi.fn(() => undefined);
    vi.spyOn(SentryCore, 'getClient').mockReturnValue({
      getOptions: () => ({}),
      getIntegrationByName,
    } as unknown as SentryCore.Client);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('captures errors that reach the Nitro `error` hook', async () => {
    const nitroApp = createNitroApp();
    const error = new Error('Database unavailable');

    setupSentryNitroApp(nitroApp, {});
    await nitroApp.callHook('error', error, { event: { req: { method: 'GET', url: 'http://localhost/api' } } });

    expect(captureExceptionSpy).toHaveBeenCalledWith(error, {
      captureContext: { contexts: { nitro: { method: 'GET', path: '/api' } } },
      mechanism: { handled: false, type: 'auto.function.nitro.captureErrorHook' },
    });
  });

  it('captures and rethrows errors thrown by a task', async () => {
    const error = new Error('Task failed');
    const tasks = createTasks({ run: () => Promise.reject(error) });

    setupSentryNitroApp(createNitroApp(), tasks);
    const handler = await tasks['db:cleanup'].resolve();

    await expect(handler.run(taskEvent)).rejects.toBe(error);
    expect(captureExceptionSpy).toHaveBeenCalledWith(error, {
      captureContext: { contexts: { nitro: { task: 'db:cleanup' } } },
      mechanism: { handled: false, type: 'auto.function.nitro.task' },
    });
  });

  it('returns the task result and keeps the other task fields', async () => {
    const tasks = createTasks({
      meta: { description: 'desc' },
      run: () => Promise.resolve({ result: 'ok' }),
    } as NitroTask);

    setupSentryNitroApp(createNitroApp(), tasks);
    const handler = (await tasks['db:cleanup'].resolve()) as NitroTask & { meta: unknown };

    await expect(handler.run(taskEvent)).resolves.toEqual({ result: 'ok' });
    expect(handler.meta).toEqual({ description: 'desc' });
    expect(captureExceptionSpy).not.toHaveBeenCalled();
  });

  it('does not wrap the cached task again on repeated resolves', async () => {
    const error = new Error('Task failed');
    const tasks = createTasks({ run: () => Promise.reject(error) });

    setupSentryNitroApp(createNitroApp(), tasks);
    await tasks['db:cleanup'].resolve();
    const handler = await tasks['db:cleanup'].resolve();

    await expect(handler.run(taskEvent)).rejects.toBe(error);
    expect(captureExceptionSpy).toHaveBeenCalledTimes(1);
  });

  it('runs a task outside a span in its own isolation scope and trace', async () => {
    const withIsolationScopeSpy = vi.spyOn(SentryCore, 'withIsolationScope');
    const startNewTraceSpy = vi.spyOn(SentryCore, 'startNewTrace');
    const tasks = createTasks({ run: () => Promise.resolve({ result: 'ok' }) });

    setupSentryNitroApp(createNitroApp(), tasks);
    const handler = await tasks['db:cleanup'].resolve();

    await expect(handler.run(taskEvent)).resolves.toEqual({ result: 'ok' });
    expect(withIsolationScopeSpy).toHaveBeenCalledTimes(1);
    expect(startNewTraceSpy).toHaveBeenCalledTimes(1);
  });

  it('runs a task inside a span in the trace of that span', async () => {
    vi.spyOn(SentryCore, 'getActiveSpan').mockReturnValue({} as SentryCore.Span);
    const withIsolationScopeSpy = vi.spyOn(SentryCore, 'withIsolationScope');
    const startNewTraceSpy = vi.spyOn(SentryCore, 'startNewTrace');
    const tasks = createTasks({ run: () => Promise.resolve({ result: 'ok' }) });

    setupSentryNitroApp(createNitroApp(), tasks);
    const handler = await tasks['db:cleanup'].resolve();

    await expect(handler.run(taskEvent)).resolves.toEqual({ result: 'ok' });
    expect(withIsolationScopeSpy).not.toHaveBeenCalled();
    expect(startNewTraceSpy).not.toHaveBeenCalled();
  });

  it('does not monitor scheduled tasks by default and still captures task errors', async () => {
    const monitor = vi.spyOn(SentryCore, 'withMonitor');
    const error = new Error('Task failed');
    const tasks = createTasks({ run: () => Promise.reject(error) });
    setupSentryNitroApp(createNitroApp(), tasks, {}, [{ cron: '@daily', tasks: ['db:cleanup'] }]);

    const handler = await tasks['db:cleanup'].resolve();
    await expect(handler.run({ ...taskEvent, payload: { scheduledTime: 123 } })).rejects.toBe(error);
    expect(monitor).not.toHaveBeenCalled();
    expect(captureExceptionSpy).toHaveBeenCalledWith(error, {
      captureContext: { contexts: { nitro: { task: 'db:cleanup' } } },
      mechanism: { handled: false, type: 'auto.function.nitro.task' },
    });
  });

  it('checks for the integration when a scheduled task runs, not when the plugin is installed', async () => {
    const monitor = vi.spyOn(SentryCore, 'withMonitor').mockImplementation((_slug, callback) => callback());
    const tasks = createTasks({ run: () => Promise.resolve({ result: 'ok' }) });
    setupSentryNitroApp(createNitroApp(), tasks, {}, [{ cron: '@daily', tasks: ['db:cleanup'] }]);
    const handler = await tasks['db:cleanup'].resolve();

    enableCronMonitoring();
    await handler.run({ ...taskEvent, payload: { scheduledTime: 123 } });
    expect(monitor).toHaveBeenCalledOnce();
  });

  it('uses the server timezone and a normalized cron config for a scheduled task', async () => {
    enableCronMonitoring();
    const monitor = vi.spyOn(SentryCore, 'withMonitor').mockImplementation((_slug, callback) => callback());
    const tasks = createTasks({ run: () => Promise.resolve({ result: 'ok' }) });
    setupSentryNitroApp(createNitroApp(), tasks, {}, [{ cron: '@daily', tasks: ['db:cleanup'] }]);

    const handler = await tasks['db:cleanup'].resolve();
    await expect(handler.run({ ...taskEvent, payload: { scheduledTime: 123 } })).resolves.toEqual({ result: 'ok' });
    expect(monitor).toHaveBeenCalledWith('db:cleanup', expect.any(Function), {
      schedule: { type: 'crontab', value: '0 0 * * *' },
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    monitor.mockClear();
    await handler.run(taskEvent);
    expect(monitor).not.toHaveBeenCalled();
  });

  it.each(['0 9 * * 1', '0 9 * * 1-5', '0 9 * * MON,2'])(
    'sends no monitor config for Cloudflare schedules with numeric weekdays (%s)',
    async cron => {
      enableCronMonitoring();
      const monitor = vi.spyOn(SentryCore, 'withMonitor').mockImplementation((_slug, callback) => callback());
      const warn = vi.spyOn(SentryCore.debug, 'warn').mockImplementation(() => undefined);
      const tasks = createTasks({ run: () => Promise.resolve({ result: 'ok' }) });
      setupSentryNitroApp(createNitroApp(), tasks, {}, [{ cron, tasks: ['db:cleanup'] }]);
      const handler = await tasks['db:cleanup'].resolve();

      await handler.run({ ...taskEvent, context: { cloudflare: {} } });
      expect(monitor).toHaveBeenCalledWith('db:cleanup', expect.any(Function), undefined);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("Can't convert"));
    },
  );

  it.each([
    ['0 9 * * MON', { cloudflare: {} }, '0 9 * * 1'],
    ['0 9 * * *', { cloudflare: {} }, '0 9 * * *'],
    ['0 9 * * 1', {}, '0 9 * * 1'],
  ])('keeps compatible weekday configs (%s)', async (cron, context, expected) => {
    enableCronMonitoring();
    const monitor = vi.spyOn(SentryCore, 'withMonitor').mockImplementation((_slug, callback) => callback());
    const tasks = createTasks({ run: () => Promise.resolve({ result: 'ok' }) });
    setupSentryNitroApp(createNitroApp(), tasks, {}, [{ cron, tasks: ['db:cleanup'] }]);
    const handler = await tasks['db:cleanup'].resolve();

    await handler.run({ ...taskEvent, context, payload: { scheduledTime: 123 } });
    expect(monitor).toHaveBeenCalledWith('db:cleanup', expect.any(Function), {
      schedule: { type: 'crontab', value: expected },
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
  });

  it('warns and sends no monitor config for a task with multiple schedules', async () => {
    enableCronMonitoring();
    const monitor = vi.spyOn(SentryCore, 'withMonitor').mockImplementation((_slug, callback) => callback());
    const warn = vi.spyOn(SentryCore.debug, 'warn').mockImplementation(() => undefined);
    const tasks = createTasks({ run: () => Promise.resolve({ result: 'ok' }) });
    setupSentryNitroApp(createNitroApp(), tasks, {}, [
      { cron: '0 0 * * *', tasks: ['db:cleanup'] },
      { cron: '0 12 * * *', tasks: ['db:cleanup'] },
    ]);

    const handler = await tasks['db:cleanup'].resolve();
    await handler.run({ ...taskEvent, payload: { scheduledTime: 123 } });
    expect(monitor).toHaveBeenCalledWith('db:cleanup', expect.any(Function), undefined);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('has multiple schedules'));
  });

  it('warns and sends no monitor config for an incompatible cron expression', async () => {
    enableCronMonitoring();
    const monitor = vi.spyOn(SentryCore, 'withMonitor').mockImplementation((_slug, callback) => callback());
    const warn = vi.spyOn(SentryCore.debug, 'warn').mockImplementation(() => undefined);
    const tasks = createTasks({ run: () => Promise.resolve({ result: 'ok' }) });
    setupSentryNitroApp(createNitroApp(), tasks, {}, [{ cron: '0 9 */2 * 1', tasks: ['db:cleanup'] }]);

    const handler = await tasks['db:cleanup'].resolve();
    await handler.run({ ...taskEvent, payload: { scheduledTime: 123 } });
    expect(monitor).toHaveBeenCalledWith('db:cleanup', expect.any(Function), undefined);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Can't convert"));
  });

  it('skips tasks without a handler', () => {
    const tasks: NitroTaskRegistry = { 'db:cleanup': { resolve: undefined } };

    expect(() => setupSentryNitroApp(createNitroApp(), tasks)).not.toThrow();
    expect(tasks['db:cleanup']?.resolve).toBeUndefined();
  });

  describe('managed tunnel', () => {
    it("serves the tunnel under the runtime config's `app.baseURL`", () => {
      const setTunnelDefaultsSpy = vi.spyOn(SentryCoreServer, 'setTunnelDefaults');

      setupSentryNitroApp(createNitroApp(), {}, { app: { baseURL: '/app/' } });

      expect(setTunnelDefaultsSpy).toHaveBeenCalledWith({ basePath: '/app/' });
    });
  });
});
