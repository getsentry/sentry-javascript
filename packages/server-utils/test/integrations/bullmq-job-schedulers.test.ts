import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import * as SentryCore from '@sentry/core';
import { afterEach, beforeEach, describe, expect, type MockInstance, test, vi } from 'vitest';
import { instrumentWorker } from '../../src/integrations/bullmq/jobSchedulers';

function schedulerJob(id: string, repeat: Record<string, unknown>, attempt: Record<string, unknown> = {}): object {
  return {
    id: `repeat:${id}:1767225600000`,
    queueQualifiedName: 'bull:reports',
    timestamp: 1767225500000,
    name: 'job',
    repeatJobKey: id,
    attemptsStarted: 1,
    attemptsMade: 0,
    opts: { repeat: { count: 1, ...repeat } },
    ...attempt,
  };
}

// BullMQ sets `finishedOn` when a job fails for the last time.
function finalFailure(job: object): object {
  return Object.assign(job, { finishedOn: Date.now() });
}

describe('bullmqJobSchedulerIntegration', () => {
  let captureCheckInSpy: MockInstance;

  beforeEach(() => {
    captureCheckInSpy = vi.spyOn(SentryCore, 'captureCheckIn').mockReturnValue('check-in-id');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function createWorker(
    opts: object = {},
  ): EventEmitter & { processFn: (job: object, ...args: unknown[]) => unknown; opts: object } {
    return Object.assign(new EventEmitter(), {
      name: 'reports',
      processFn: vi.fn((_job: object, ..._args: unknown[]) => 'result'),
      opts,
    });
  }

  function runJob(
    job: object,
    outcome: 'completed' | 'failed' = 'completed',
    worker = createWorker(),
    major: 5 | 6 = 5,
  ): void {
    instrumentWorker(worker, {}, major);
    worker.processFn(job);
    if (outcome === 'failed') {
      worker.emit('failed', finalFailure(job), new Error('boom'), 'active');
    } else {
      worker.emit('completed', job, 'result', 'active');
    }
  }

  function sentConfig(repeat: Record<string, unknown>, major: 5 | 6 = 5): unknown {
    runJob(schedulerJob('my-scheduler', repeat), 'completed', createWorker(), major);
    return captureCheckInSpy.mock.calls[0]?.[1];
  }

  test('sends in_progress and ok check-ins with the scheduler id as slug', () => {
    runJob(schedulerJob('daily-report', { pattern: '0 9 * * 1-5', tz: 'Europe/Vienna' }));

    const config = { schedule: { type: 'crontab', value: '0 9 * * 1-5' }, timezone: 'Europe/Vienna' };
    expect(captureCheckInSpy).toHaveBeenNthCalledWith(
      1,
      { monitorSlug: 'reports-daily-report', status: 'in_progress', checkInId: expect.stringMatching(/^[\da-f]{32}$/) },
      config,
    );
    const checkInId = captureCheckInSpy.mock.calls[0]?.[0].checkInId;
    expect(captureCheckInSpy).toHaveBeenNthCalledWith(
      2,
      { monitorSlug: 'reports-daily-report', status: 'ok', checkInId, duration: expect.any(Number) },
      config,
    );
  });

  const crontab = (value: string, timezone = 'UTC'): object => ({ schedule: { type: 'crontab', value }, timezone });
  const interval = (value: number, unit = 'minute'): object => ({ schedule: { type: 'interval', value, unit } });

  test.each<[Record<string, unknown>, 5 | 6, object]>([
    [{ pattern: '0 0 9 * * *', tz: 'UTC' }, 5, crontab('0 9 * * *')],
    [{ pattern: '*/15 9-17 * * mon-fri', tz: 'UTC' }, 5, crontab('*/15 9-17 * * 1-5')],
    [{ pattern: '0 0 * * 1#2', tz: 'UTC' }, 5, crontab('0 0 * * 1#2')],
    [{ pattern: '@daily', tz: 'UTC' }, 5, crontab('0 0 * * *')],
    [{ pattern: '0 * * * *' }, 5, crontab('0 * * * *', Intl.DateTimeFormat().resolvedOptions().timeZone)],
    [{ pattern: '0 * * * *', tz: 'Europe/Vienna', utc: true }, 5, crontab('0 * * * *')],
    [{ pattern: '0 * * * *', tz: 'Europe/Vienna', utc: 1 }, 5, crontab('0 * * * *')],
    [{ pattern: '0 * * * *', tz: 'Europe/Vienna', utc: true }, 6, crontab('0 * * * *', 'Europe/Vienna')],
    [{ pattern: '0 9 * * 1', nthDayOfWeek: 2, tz: 'UTC' }, 5, crontab('0 9 * * 1#2')],
    [{ pattern: '0 0 9 * * mon', nthDayOfWeek: 2, tz: 'UTC' }, 5, crontab('0 9 * * 1#2')],
    [{ pattern: '0 9 * * 1', nthDayOfWeek: 2, tz: 'UTC' }, 6, crontab('0 9 * * 1')],
    [{ every: 300_000 }, 5, interval(5)],
    [{ every: 7_200_000 }, 5, interval(2, 'hour')],
    [{ every: 86_400_000 }, 5, interval(24, 'hour')],
    [{ every: 604_800_000 }, 5, interval(168, 'hour')],
    // Its jobs only run from the start date, and the monitor is created by the first check-in.
    [{ every: 60_000, startDate: Date.now() + 86_400_000 }, 5, interval(1)],
  ])('sends the config for %j on BullMQ %i', (repeat, major, config) => {
    expect(sentConfig(repeat, major)).toEqual(config);
  });

  const legacyId = createHash('md5')
    .update(`job::${Date.UTC(2030, 0, 1)}::60000`)
    .digest('hex');

  // Each row uses its own scheduler id, since reasons are logged once per scheduler.
  test.each<[Record<string, unknown>, string, string?]>([
    [{ every: 60_000, limit: 3 }, 'limit'],
    [{ every: 60_000, endDate: Date.now() + 60_000 }, 'endDate'],
    [{ every: 30_000 }, 'every'],
    [{ every: 90_000 }, 'every'],
    [{}, 'no pattern or every'],
    [{ pattern: '*/10 * * * * *', tz: 'UTC' }, 'pattern or time zone'],
    [{ pattern: '0 0 15W * *', tz: 'UTC' }, 'pattern or time zone'],
    [{ pattern: '0 0 1-31 * 1', tz: 'UTC' }, 'pattern or time zone'],
    [{ pattern: '0 0 * * * * 2026', tz: 'UTC' }, 'pattern or time zone'],
    [{ pattern: '0 * * * *', tz: 'UTC+5' }, 'pattern or time zone'],
    [{ pattern: '0 * * * *', tz: 'Not/AZone' }, 'pattern or time zone'],
    [{ pattern: '0 9 * * *', nthDayOfWeek: 2, tz: 'UTC' }, 'nthDayOfWeek'],
    [{ pattern: '0 9 * * 1-5', nthDayOfWeek: 2, tz: 'UTC' }, 'nthDayOfWeek'],
    [{ pattern: '0 9 * * 1,3', nthDayOfWeek: 2, tz: 'UTC' }, 'nthDayOfWeek'],
    [{ pattern: '0 9 * * 5L', nthDayOfWeek: 2, tz: 'UTC' }, 'nthDayOfWeek'],
    [{ pattern: '0 9 * * 1#3', nthDayOfWeek: 2, tz: 'UTC' }, 'nthDayOfWeek'],
    [{ pattern: '0 9 1 * 1', nthDayOfWeek: 2, tz: 'UTC' }, 'nthDayOfWeek'],
    [{ pattern: '0 9 * * 1', nthDayOfWeek: 6, tz: 'UTC' }, 'nthDayOfWeek'],
    [{ pattern: '0 9 * * 1', nthDayOfWeek: '2', tz: 'UTC' }, 'nthDayOfWeek'],
    [{ every: 60_000, endDate: new Date(Date.UTC(2030, 0, 1)).toISOString() }, 'queue.add', legacyId],
  ])('skips %j and logs why', (repeat, reason, id = `reason-${JSON.stringify(repeat)}`) => {
    const logSpy = vi.spyOn(SentryCore.debug, 'log').mockImplementation(() => undefined);
    runJob(schedulerJob(id, repeat), 'failed');
    const worker = createWorker();
    instrumentWorker(worker, {}, 5);
    worker.emit('failed', finalFailure(schedulerJob(id, repeat)), new Error('stalled'), 'active');

    expect(captureCheckInSpy).not.toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining(reason));
  });

  test('logs each reason for a scheduler once', () => {
    const logSpy = vi.spyOn(SentryCore.debug, 'log').mockImplementation(() => undefined);
    const worker = createWorker();
    instrumentWorker(worker, {}, 5);
    for (const repeat of [{ every: 30_000 }, { every: 60_000, limit: 3 }, { every: 30_000 }]) {
      worker.emit('completed', schedulerJob('changing', repeat), 'result', 'active');
    }

    expect(logSpy).toHaveBeenCalledTimes(2);
    expect(logSpy).toHaveBeenNthCalledWith(1, expect.stringContaining('every'));
    expect(logSpy).toHaveBeenNthCalledWith(2, expect.stringContaining('limit'));
  });

  test.each([
    ['a job that is not from a scheduler', { name: 'job', opts: {} }],
    [
      'a legacy repeatable job',
      schedulerJob(createHash('md5').update('job::::60000').digest('hex'), { every: 60_000, offset: 1000 }),
    ],
    [
      'a legacy repeatable job with a jobId and tz',
      schedulerJob(createHash('md5').update('job:my-id::UTC:0 * * * *').digest('hex'), {
        pattern: '0 * * * *',
        tz: 'UTC',
        jobId: 'my-id',
      }),
    ],
    [
      'a legacy repeatable job from a queue that hashes keys with sha1',
      schedulerJob(createHash('sha1').update('job::::60000').digest('hex'), { every: 60_000 }),
    ],
    ['a legacy repeatable job with an unhashed key', schedulerJob('job::::60000', { every: 60_000 })],
    ['a legacy repeatable job with a custom key', schedulerJob('custom-key', { every: 60_000, key: 'custom-key' })],
    ['an excluded scheduler', schedulerJob('cache-warmup', { every: 60_000 })],
    ['a scheduler matching an excluded pattern', schedulerJob('tmp-cleanup', { every: 60_000 })],
  ])('ignores %s', (_, job) => {
    const worker = createWorker();
    instrumentWorker(worker, { excludeJobs: ['cache-warmup', /^tmp-/] }, 5);
    worker.processFn(job);
    worker.emit('failed', finalFailure(job));

    expect(captureCheckInSpy).not.toHaveBeenCalled();
  });

  test("ignores a legacy repeatable job hashed with the worker's repeatKeyHashAlgorithm", () => {
    const worker = createWorker({ settings: { repeatKeyHashAlgorithm: 'sha384' } });
    const job = schedulerJob(createHash('sha384').update('job::::60000').digest('hex'), { every: 60_000 });
    runJob(job, 'completed', worker);

    expect(captureCheckInSpy).not.toHaveBeenCalled();
  });

  test.each(['0123456789abcdef0123456789abcdef', 'a:b:c:d:e'])('monitors a scheduler with the id %j', id => {
    runJob(schedulerJob(id, { every: 60_000 }));

    expect(captureCheckInSpy).toHaveBeenCalledWith(
      expect.objectContaining({ monitorSlug: `reports-${id}`, status: 'ok' }),
      expect.anything(),
    );
  });

  test('skips a scheduler whose slug is empty or taken by a scheduler in another queue', () => {
    vi.spyOn(SentryCore.debug, 'warn').mockImplementation(() => undefined);
    const workerFor = (queue: string): ReturnType<typeof createWorker> => {
      const worker = Object.assign(createWorker(), { name: queue });
      instrumentWorker(worker, {}, 5);
      return worker;
    };
    const job = (queue: string, id: string, prefix = 'bull'): object =>
      schedulerJob(id, { every: 60_000 }, { queueQualifiedName: `${prefix}:${queue}` });

    const running = job('email', 'digest-daily');
    workerFor('email').processFn(running);
    workerFor('email-digest').emit('completed', job('email-digest', 'daily'), 'result', 'active');
    workerFor('email').emit('completed', job('email', 'digest-daily', 'other'), 'result', 'active');
    workerFor('邮件').emit('completed', job('邮件', '邮件'), 'result', 'active');
    workerFor('email').emit('completed', running, 'result', 'active');

    expect(captureCheckInSpy.mock.calls.map(([checkIn]) => [checkIn.monitorSlug, checkIn.status])).toEqual([
      ['email-digest-daily', 'in_progress'],
      ['email-digest-daily', 'ok'],
    ]);
  });

  describe('traces and errors', () => {
    const traceId = (): string =>
      SentryCore.getActiveSpan()?.spanContext().traceId ?? SentryCore.getCurrentScope().getPropagationContext().traceId;
    let checkInTraces: string[];
    let captureExceptionSpy: MockInstance;

    beforeEach(() => {
      checkInTraces = [];
      captureCheckInSpy.mockImplementation(() => {
        checkInTraces.push(traceId());
        return 'check-in-id';
      });
      captureExceptionSpy = vi.spyOn(SentryCore, 'captureException').mockImplementation(() => {
        checkInTraces.push(`exception ${traceId()}`);
        return 'event-id';
      });
    });

    test('keeps a run on one trace across retries on other workers', () => {
      const repeat = { every: 60_000 };
      const firstWorker = createWorker();
      instrumentWorker(firstWorker, {}, 5);
      firstWorker.processFn(schedulerJob('my-scheduler', repeat));

      const retry = schedulerJob('my-scheduler', repeat, { attemptsStarted: 2, attemptsMade: 1 });
      runJob(retry, 'failed');

      const [inProgress] = checkInTraces;
      expect(checkInTraces).toEqual([inProgress, `exception ${inProgress}`, inProgress]);
    });

    test('captures the error of the last attempt on the run trace', () => {
      const worker = createWorker();
      instrumentWorker(worker, {}, 5);
      const job = schedulerJob('my-scheduler', { every: 60_000 });
      worker.processFn(job);
      const error = new Error('boom');
      worker.emit('failed', Object.assign(job, { attemptsMade: 1 }), error, 'active');
      expect(captureExceptionSpy).not.toHaveBeenCalled();

      worker.emit('failed', finalFailure(job), error, 'active');
      expect(captureExceptionSpy).toHaveBeenCalledTimes(1);
      expect(captureExceptionSpy).toHaveBeenCalledWith(error, {
        mechanism: { handled: false, type: 'auto.function.bullmq' },
      });
      expect(captureCheckInSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: 'error' }),
        expect.anything(),
      );
      const [inProgress] = checkInTraces;
      expect(checkInTraces).toEqual([inProgress, `exception ${inProgress}`, inProgress]);
    });
  });

  test('calls the processor with the worker and its arguments', () => {
    const worker = createWorker();
    const processor = worker.processFn;
    instrumentWorker(worker, {}, 5);
    const job = schedulerJob('my-scheduler', { every: 60_000 });

    expect(worker.processFn.call(worker, job, 'token')).toBe('result');
    expect(processor).toHaveBeenCalledWith(job, 'token');
    expect(vi.mocked(processor).mock.contexts[0]).toBe(worker);
  });

  test.each([
    ['failed', 'error', { attemptsStarted: 3, finishedOn: Date.now() }],
    ['completed', 'ok', {}],
  ])('sends a check-in for a job that is %s without running the processor', (event, status, attempt) => {
    const worker = createWorker();
    instrumentWorker(worker, {}, 5);
    worker.emit(event, schedulerJob('my-scheduler', { every: 60_000 }, attempt), new Error('boom'), 'active');

    expect(captureCheckInSpy).toHaveBeenCalledTimes(1);
    expect(captureCheckInSpy).toHaveBeenCalledWith(
      { monitorSlug: 'reports-my-scheduler', status, checkInId: expect.any(String) },
      { schedule: { type: 'interval', value: 1, unit: 'minute' } },
    );
  });

  test.each([
    ['a retry', { attemptsStarted: 2, attemptsMade: 1 }],
    ['a rerun of a stalled job', { attemptsStarted: 2, attemptsMade: 0 }],
  ])('sends no in_progress check-in for %s', (_, attempt) => {
    runJob(schedulerJob('my-scheduler', { every: 60_000 }, attempt));

    expect(captureCheckInSpy.mock.calls.map(([checkIn]) => checkIn.status)).toEqual(['ok']);
  });

  test('skips patterns with a custom repeat strategy', () => {
    const logSpy = vi.spyOn(SentryCore.debug, 'log').mockImplementation(() => undefined);
    const worker = createWorker({ settings: { repeatStrategy: () => Date.now() } });
    instrumentWorker(worker, {}, 5);
    for (const repeat of [{ pattern: '0 * * * *', tz: 'UTC' }, { every: 60_000 }]) {
      const job = schedulerJob('my-scheduler', repeat);
      worker.processFn(job);
      worker.emit('completed', job, 'result', 'active');
    }

    expect(captureCheckInSpy.mock.calls.map(([, config]) => config)).toEqual([
      { schedule: { type: 'interval', value: 1, unit: 'minute' } },
      { schedule: { type: 'interval', value: 1, unit: 'minute' } },
    ]);
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('repeatStrategy'));
  });

  test('instruments a worker only once', () => {
    const worker = createWorker();
    instrumentWorker(worker, {}, 5);
    runJob(schedulerJob('my-scheduler', { every: 60_000 }), 'completed', worker);

    expect(captureCheckInSpy).toHaveBeenCalledTimes(2);
  });

  test('does not throw into the worker when sending a check-in fails', () => {
    captureCheckInSpy.mockImplementation(() => {
      throw new Error('sentry failed');
    });

    expect(() => runJob(schedulerJob('my-scheduler', { every: 60_000 }))).not.toThrow();
  });
});
