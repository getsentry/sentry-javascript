import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import * as SentryCore from '@sentry/core';
import { afterEach, beforeEach, describe, expect, type MockInstance, test, vi } from 'vitest';
import { BullMQTelemetry } from '../../src/integrations/bullmq';
import { _INTERNAL_resetBullMQJobSchedulerState, instrumentWorker } from '../../src/integrations/bullmq/jobSchedulers';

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
    _INTERNAL_resetBullMQJobSchedulerState();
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

  function expectSkipped(repeat: Record<string, unknown>, major: 5 | 6 = 5): void {
    runJob(schedulerJob('my-scheduler', repeat), 'failed', createWorker(), major);
    const worker = createWorker();
    instrumentWorker(worker, {}, major);
    worker.emit('failed', finalFailure(schedulerJob('my-scheduler', repeat)), new Error('stalled'), 'active');
    expect(captureCheckInSpy).not.toHaveBeenCalled();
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

  test('sends an error check-in when the job fails', () => {
    runJob(schedulerJob('daily-report', { every: 60_000 }), 'failed');

    expect(captureCheckInSpy).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'error' }), expect.anything());
  });

  test.each([
    ['0 0 9 * * *', '0 9 * * *'],
    ['*/15 9-17 * * mon-fri', '*/15 9-17 * * 1-5'],
    ['0 0 1 JAN *', '0 0 1 1 *'],
    ['0 0 L * *', '0 0 L * *'],
    ['0 0 * * 5L', '0 0 * * 5L'],
    ['0 0 * * 1#2', '0 0 * * 1#2'],
    ['0 0 1 * 1', '0 0 1 * 1'],
    ['0 0 1 * 0-6', '0 0 1 * 0-6'],
    ['@daily', '0 0 * * *'],
  ])('converts pattern %j to crontab %j', (pattern, crontab) => {
    expect(sentConfig({ pattern, tz: 'UTC' })).toEqual({
      schedule: { type: 'crontab', value: crontab },
      timezone: 'UTC',
    });
  });

  test.each([
    '*/10 * * * * *',
    '0 0 ? * 1',
    '0 0 15W * *',
    '0 0 */2 * 1',
    '0 0 1 * */2',
    '0 0 1-31 * 1',
    '0 0 * * * * 2026',
  ])('skips pattern %j', pattern => {
    expectSkipped({ pattern, tz: 'UTC' });
  });

  test('uses the local time zone without tz', () => {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(sentConfig({ pattern: '0 * * * *' })).toEqual({
      schedule: { type: 'crontab', value: '0 * * * *' },
      timezone,
    });
  });

  test.each([true, 1])('uses UTC with utc: %j', utc => {
    expect(sentConfig({ pattern: '0 * * * *', tz: 'Europe/Vienna', utc })).toEqual({
      schedule: { type: 'crontab', value: '0 * * * *' },
      timezone: 'UTC',
    });
  });

  test('ignores utc on BullMQ 6', () => {
    expect(sentConfig({ pattern: '0 * * * *', tz: 'Europe/Vienna', utc: true }, 6)).toEqual({
      schedule: { type: 'crontab', value: '0 * * * *' },
      timezone: 'Europe/Vienna',
    });
  });

  test.each([
    ['0 9 * * 1', '0 9 * * 1#2'],
    ['0 0 9 * * mon', '0 9 * * 1#2'],
  ])('reads nthDayOfWeek with %j as %j', (pattern, crontab) => {
    expect(sentConfig({ pattern, nthDayOfWeek: 2, tz: 'UTC' })).toEqual({
      schedule: { type: 'crontab', value: crontab },
      timezone: 'UTC',
    });
  });

  test.each([
    ['0 9 * * *', 2],
    ['0 9 * * 1-5', 2],
    ['0 9 * * 1,3', 2],
    ['0 9 * * 5L', 2],
    ['0 9 * * 1#3', 2],
    ['0 9 1 * 1', 2],
    ['0 9 * * 1', 6],
    ['0 9 * * 1', '2'],
  ])('skips %j with nthDayOfWeek %j', (pattern, nthDayOfWeek) => {
    expectSkipped({ pattern, nthDayOfWeek, tz: 'UTC' });
  });

  test('ignores nthDayOfWeek on BullMQ 6', () => {
    expect(sentConfig({ pattern: '0 9 * * 1', nthDayOfWeek: 2, tz: 'UTC' }, 6)).toEqual({
      schedule: { type: 'crontab', value: '0 9 * * 1' },
      timezone: 'UTC',
    });
  });

  test('logs why a scheduler is not monitored once', () => {
    const logSpy = vi.spyOn(SentryCore.debug, 'log').mockImplementation(() => undefined);
    const worker = createWorker();
    instrumentWorker(worker, {}, 5);
    for (let run = 0; run < 2; run++) {
      const job = schedulerJob('limited', { every: 60_000, limit: 3 });
      worker.processFn(job);
      worker.emit('completed', job, 'result', 'active');
    }

    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledWith(
      '[BullMQJobScheduler] Not monitoring reports-limited: it sets a limit, so it stops after a number of runs.',
    );
  });

  test.each([
    [{ every: 60_000, limit: 3 }, 'it sets a limit, so it stops after a number of runs'],
    [{ every: 60_000, endDate: Date.now() + 60_000 }, 'it sets an endDate, so it stops'],
    [{ every: 30_000 }, 'its every is not a whole number of minutes'],
    [{ every: 90_000 }, 'its every is not a whole number of minutes'],
    [{}, 'it has no pattern or every'],
    [{ pattern: '*/10 * * * * *', tz: 'UTC' }, 'Sentry can\'t express its pattern "*/10 * * * * *"'],
    [{ pattern: '0 9 * * *', nthDayOfWeek: 2, tz: 'UTC' }, "Sentry can't express its nthDayOfWeek"],
    [{ pattern: '0 * * * *', tz: 'UTC+5' }, 'its tz "UTC+5" is not an IANA time zone name'],
    [{ pattern: '0 * * * *', tz: 'Not/AZone' }, 'its tz "Not/AZone" is not an IANA time zone name'],
  ])('logs why %j is not monitored', (repeat, reason) => {
    const logSpy = vi.spyOn(SentryCore.debug, 'log').mockImplementation(() => undefined);
    const id = `reason-${JSON.stringify(repeat)}`;
    runJob(schedulerJob(id, repeat));

    expect(captureCheckInSpy).not.toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalledWith(`[BullMQJobScheduler] Not monitoring reports-${id}: ${reason}.`);
  });

  test.each([
    ['задачи', 'отчёт'],
    ['邮件', '邮件'],
  ])('does not monitor queue %j with scheduler %j, which get an empty Sentry slug', (queue, id) => {
    const logSpy = vi.spyOn(SentryCore.debug, 'log').mockImplementation(() => undefined);
    const worker = Object.assign(createWorker(), { name: queue });
    instrumentWorker(worker, {}, 5);
    for (let run = 0; run < 2; run++) {
      const job = schedulerJob(id, { every: 60_000 });
      worker.processFn(job);
      worker.emit('completed', job, 'result', 'active');
    }

    expect(captureCheckInSpy).not.toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledWith(
      `[BullMQJobScheduler] Not monitoring ${queue}-${id}: Sentry would make an empty monitor slug from it, since it keeps only ASCII letters, numbers, - and _.`,
    );
  });

  test('logs why a pattern is not monitored with a custom repeat strategy', () => {
    const logSpy = vi.spyOn(SentryCore.debug, 'log').mockImplementation(() => undefined);
    runJob(
      schedulerJob('custom-strategy', { pattern: '0 * * * *', tz: 'UTC' }),
      'completed',
      createWorker({ settings: { repeatStrategy: () => Date.now() } }),
    );

    expect(logSpy).toHaveBeenCalledWith(
      '[BullMQJobScheduler] Not monitoring reports-custom-strategy: the worker has a custom repeatStrategy.',
    );
  });

  test('logs each reason for a scheduler once', () => {
    const logSpy = vi.spyOn(SentryCore.debug, 'log').mockImplementation(() => undefined);
    const worker = createWorker();
    instrumentWorker(worker, {}, 5);
    for (const repeat of [{ every: 30_000 }, { every: 60_000, limit: 3 }, { every: 30_000 }]) {
      worker.emit('completed', schedulerJob('changing', repeat), 'result', 'active');
    }

    expect(logSpy.mock.calls.map(([message]) => message)).toEqual([
      '[BullMQJobScheduler] Not monitoring reports-changing: its every is not a whole number of minutes.',
      '[BullMQJobScheduler] Not monitoring reports-changing: it sets a limit, so it stops after a number of runs.',
    ]);
  });

  test('skips a fixed UTC offset', () => {
    expectSkipped({ pattern: '0 * * * *', tz: 'UTC+5' });
  });

  test.each([
    [300_000, { type: 'interval', value: 5, unit: 'minute' }],
    [7_200_000, { type: 'interval', value: 2, unit: 'hour' }],
    [86_400_000, { type: 'interval', value: 24, unit: 'hour' }],
    [604_800_000, { type: 'interval', value: 168, unit: 'hour' }],
  ])('converts every %j ms to an interval', (every, schedule) => {
    expect(sentConfig({ every })).toEqual({ schedule });
  });

  test.each([30_000, 90_000])('skips every %j ms', every => {
    expectSkipped({ every });
  });

  test.each([{ limit: 3 }, { endDate: Date.now() + 60_000 }])('skips a scheduler that ends: %j', end => {
    expectSkipped({ every: 60_000, ...end });
  });

  // Its jobs only run from the start date, and the monitor is created by the first check-in.
  test('monitors a scheduler with a start date', () => {
    expect(sentConfig({ every: 60_000, startDate: Date.now() + 86_400_000 })).toEqual({
      schedule: { type: 'interval', value: 1, unit: 'minute' },
    });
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

  test('logs that a legacy repeatable job with an endDate is not monitored once', () => {
    const logSpy = vi.spyOn(SentryCore.debug, 'log').mockImplementation(() => undefined);
    const endDate = Date.UTC(2030, 0, 1);
    const id = createHash('md5').update(`job::${endDate}::60000`).digest('hex');
    const worker = createWorker();
    instrumentWorker(worker, {}, 5);
    for (let run = 0; run < 2; run++) {
      const job = schedulerJob(id, { every: 60_000, endDate: new Date(endDate).toISOString() });
      worker.processFn(job);
      worker.emit('completed', job, 'result', 'active');
    }

    expect(captureCheckInSpy).not.toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledWith(
      `[BullMQJobScheduler] Not monitoring reports-${id}: it's a repeatable job added with queue.add, not a job scheduler.`,
    );
  });

  test.each(['0123456789abcdef0123456789abcdef', 'a:b:c:d:e'])('monitors a scheduler with the id %j', id => {
    runJob(schedulerJob(id, { every: 60_000 }));

    expect(captureCheckInSpy).toHaveBeenCalledWith(
      expect.objectContaining({ monitorSlug: `reports-${id}`, status: 'ok' }),
      expect.anything(),
    );
  });

  test.each([
    ['Nightly-Sync', 'nightly-sync'],
    ['nightly.sync', 'nightlysync'],
    [`${'x'.repeat(50)}-a`, `${'x'.repeat(50)}-b`],
  ])('monitors neither %j nor %j, which share a Sentry monitor', (firstId, secondId) => {
    const warnSpy = vi.spyOn(SentryCore.debug, 'warn').mockImplementation(() => undefined);
    const worker = createWorker();
    instrumentWorker(worker, {}, 5);
    for (const id of [firstId, secondId, firstId, secondId]) {
      worker.emit('completed', schedulerJob(id, { every: 60_000 }), 'result', 'active');
    }

    expect(captureCheckInSpy.mock.calls.map(([checkIn]) => checkIn.monitorSlug)).toEqual([`reports-${firstId}`]);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        `Not monitoring job scheduler "${firstId}" in queue "reports" and job scheduler "${secondId}" in queue "reports": both use the Sentry monitor`,
      ),
    );
  });

  test('monitors neither of two schedulers in different queues whose slugs are the same', () => {
    const warnSpy = vi.spyOn(SentryCore.debug, 'warn').mockImplementation(() => undefined);
    const runs = [
      ['email', 'digest-daily'],
      ['email-digest', 'daily'],
      ['email', 'digest-daily'],
    ] as const;
    for (const [queue, id] of runs) {
      const worker = Object.assign(createWorker(), { name: queue });
      instrumentWorker(worker, {}, 5);
      const job = schedulerJob(id, { every: 60_000 }, { queueQualifiedName: `bull:${queue}` });
      worker.emit('completed', job, 'result', 'active');
    }

    expect(captureCheckInSpy.mock.calls.map(([checkIn]) => checkIn.monitorSlug)).toEqual(['email-digest-daily']);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        'Not monitoring job scheduler "digest-daily" in queue "email" and job scheduler "daily" in queue "email-digest": both use the Sentry monitor email-digest-daily.',
      ),
    );
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringMatching(
        /If that monitor exists, it reports missed check-ins until you give one scheduler a different id or exclude one with excludeJobs\.$/,
      ),
    );
  });

  test('closes a check-in that opened before its slug turned out to be shared', () => {
    vi.spyOn(SentryCore.debug, 'warn').mockImplementation(() => undefined);
    const worker = createWorker();
    instrumentWorker(worker, {}, 5);
    const running = schedulerJob('Shared-Late', { every: 60_000 });
    worker.processFn(running);
    worker.emit('completed', schedulerJob('shared-late', { every: 60_000 }), 'result', 'active');
    worker.emit('completed', running, 'result', 'active');

    expect(captureCheckInSpy.mock.calls.map(([checkIn]) => [checkIn.monitorSlug, checkIn.status])).toEqual([
      ['reports-Shared-Late', 'in_progress'],
      ['reports-Shared-Late', 'ok'],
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

    test('runs each run in its own trace and sends both check-ins on it', () => {
      const worker = createWorker();
      const processorTraces: string[] = [];
      vi.mocked(worker.processFn).mockImplementation(() => void processorTraces.push(traceId()));
      runJob(schedulerJob('my-scheduler', { every: 60_000 }), 'completed', worker);
      runJob(
        schedulerJob('my-scheduler', { every: 60_000 }, { id: 'repeat:my-scheduler:1767225660000' }),
        'completed',
        worker,
      );

      const outerTrace = traceId();
      const [firstRun, , secondRun] = checkInTraces;
      expect(checkInTraces).toEqual([firstRun, firstRun, secondRun, secondRun]);
      expect(processorTraces).toEqual([firstRun, secondRun]);
      expect(new Set([firstRun, secondRun, outerTrace]).size).toBe(3);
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

    test('leaves errors to BullMQTelemetry', () => {
      runJob(
        schedulerJob('my-scheduler', { every: 60_000 }),
        'failed',
        createWorker({ telemetry: new BullMQTelemetry() }),
      );

      expect(captureExceptionSpy).not.toHaveBeenCalled();
      expect(captureCheckInSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: 'error' }),
        expect.anything(),
      );
    });

    test('uses the active span, as with BullMQTelemetry', () => {
      const span = new SentryCore.SentryNonRecordingSpan({ traceId: 'a'.repeat(32), spanId: 'b'.repeat(16) });
      SentryCore.withActiveSpan(span, () => runJob(schedulerJob('my-scheduler', { every: 60_000 })));

      expect(checkInTraces).toEqual(['a'.repeat(32), 'a'.repeat(32)]);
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

  test('sends an error check-in for a job that fails without running the processor', () => {
    const worker = createWorker();
    instrumentWorker(worker, {}, 5);
    const job = finalFailure(schedulerJob('my-scheduler', { every: 60_000 }, { attemptsStarted: 3 }));
    worker.emit('failed', job, new Error('job started more than allowable limit'), 'active');

    expect(captureCheckInSpy).toHaveBeenCalledTimes(1);
    expect(captureCheckInSpy).toHaveBeenCalledWith(
      { monitorSlug: 'reports-my-scheduler', status: 'error', checkInId: expect.any(String) },
      { schedule: { type: 'interval', value: 1, unit: 'minute' } },
    );
  });

  test('keeps one check-in open across retries, on any worker', () => {
    const repeat = { every: 60_000 };
    const firstWorker = createWorker();
    instrumentWorker(firstWorker, {}, 5);
    const firstAttempt = schedulerJob('my-scheduler', repeat);
    firstWorker.processFn(firstAttempt);
    firstWorker.emit('failed', Object.assign(firstAttempt, { attemptsMade: 1 }), new Error('boom'), 'active');

    const secondWorker = createWorker();
    instrumentWorker(secondWorker, {}, 5);
    const retry = schedulerJob('my-scheduler', repeat, { attemptsStarted: 2, attemptsMade: 1 });
    secondWorker.processFn(retry);
    secondWorker.emit('completed', retry, 'result', 'active');

    const checkIns = captureCheckInSpy.mock.calls.map(([checkIn]) => checkIn);
    const checkInId = checkIns[0].checkInId;
    // Without a duration, Sentry measures from the first attempt's `in_progress` check-in.
    expect(checkIns).toEqual([
      { monitorSlug: 'reports-my-scheduler', status: 'in_progress', checkInId },
      { monitorSlug: 'reports-my-scheduler', status: 'ok', checkInId },
    ]);
  });

  test.each([
    ['a retry', { attemptsStarted: 2, attemptsMade: 1 }],
    ['a rerun of a stalled job', { attemptsStarted: 2, attemptsMade: 0 }],
  ])('sends no in_progress check-in for %s', (_, attempt) => {
    runJob(schedulerJob('my-scheduler', { every: 60_000 }, attempt));

    expect(captureCheckInSpy.mock.calls.map(([checkIn]) => checkIn.status)).toEqual(['ok']);
  });

  test('uses a different check-in id for each run', () => {
    runJob(schedulerJob('my-scheduler', { every: 60_000 }));
    runJob(schedulerJob('my-scheduler', { every: 60_000 }, { id: 'repeat:my-scheduler:1767225660000' }));

    const [first, , second] = captureCheckInSpy.mock.calls.map(([checkIn]) => checkIn.checkInId);
    expect(first).not.toBe(second);
  });

  test('sends an ok check-in for a job that completes without running the processor', () => {
    const worker = createWorker();
    instrumentWorker(worker, {}, 5);
    worker.emit('completed', schedulerJob('my-scheduler', { every: 60_000 }), 'result', 'active');

    expect(captureCheckInSpy).toHaveBeenCalledWith(
      { monitorSlug: 'reports-my-scheduler', status: 'ok', checkInId: expect.any(String) },
      { schedule: { type: 'interval', value: 1, unit: 'minute' } },
    );
  });

  test('skips patterns with a custom repeat strategy', () => {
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

  test('logs at most 100 skipped schedulers', () => {
    const logSpy = vi.spyOn(SentryCore.debug, 'log').mockImplementation(() => undefined);
    const worker = createWorker();
    instrumentWorker(worker, {}, 5);
    for (let i = 0; i < 150; i++) {
      worker.emit('completed', schedulerJob(`capped-${i}`, { every: 30_000 }), 'result', 'active');
    }

    expect(
      logSpy.mock.calls.filter(([message]) => String(message).includes('reports-capped-')).length,
    ).toBeLessThanOrEqual(100);
    expect(logSpy).not.toHaveBeenCalledWith(expect.stringContaining('reports-capped-149:'));
  });
});
