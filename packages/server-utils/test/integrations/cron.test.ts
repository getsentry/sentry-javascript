import type { MonitorConfig } from '@sentry/core';
import { debug, setCurrentClient } from '@sentry/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onSetTime, wrapJob } from '../../src/integrations/cron';
import { cronExpressionToMonitorConfig, wrapScheduledJob } from '../../src/utils/cronMonitoring';
import { _INTERNAL_resetCronMonitorSlugs } from '../../src/utils/cronMonitorSlug';
import { getDefaultTestClientOptions, TestClient } from '../mocks/client';

describe('onSetTime', () => {
  let sentConfigs: Array<MonitorConfig | undefined>;

  beforeEach(() => {
    sentConfigs = [];
    const client = new TestClient(getDefaultTestClientOptions());
    client.captureCheckIn = (_checkIn, monitorConfig) => {
      sentConfigs.push(monitorConfig);
      return 'check-in-id';
    };
    setCurrentClient(client);
  });

  const createJob = () => {
    const onTick = wrapScheduledJob(
      () => {},
      'my-job',
      cronExpressionToMonitorConfig('0 9 * * *', 'UTC', 'cron'),
      'auto.function.cron',
    );
    return { cronTime: {} as unknown, _callbacks: [onTick], onTick };
  };

  // `setTime` assigns the new `CronTime` before the channel's `end` fires.
  const setTime = (job: ReturnType<typeof createJob>, cronTime: unknown, applied = true): void => {
    if (applied) {
      job.cronTime = cronTime;
    }
    onSetTime({ arguments: [cronTime], self: job });
  };

  it('sends the new schedule after setTime', () => {
    const job = createJob();
    setTime(job, { source: '30 10 * * 1-5', timeZone: 'Europe/Vienna' });
    job.onTick();

    expect(sentConfigs[0]).toEqual({
      schedule: { type: 'crontab', value: '30 10 * * 1-5' },
      timezone: 'Europe/Vienna',
    });
  });

  it.each([
    ['a date', { source: new Date(), timeZone: 'UTC' }],
    ['a UTC offset', { source: '0 9 * * *', utcOffset: 60 }],
    ['a sub-minute cron', { source: '*/10 * * * * *', timeZone: 'UTC' }],
  ])('stops checking in after setTime with %s', (_, cronTime) => {
    const job = createJob();
    setTime(job, cronTime);
    job.onTick();

    expect(sentConfigs).toEqual([]);
  });

  it('keeps the old schedule when setTime throws', () => {
    const job = createJob();
    setTime(job, '30 10 * * *', false);
    job.onTick();

    expect(sentConfigs[0]?.schedule).toEqual({ type: 'crontab', value: '0 9 * * *' });
  });
});

describe('wrapJob', () => {
  let sentSlugs: string[];

  beforeEach(() => {
    _INTERNAL_resetCronMonitorSlugs();
    sentSlugs = [];
    const client = new TestClient(getDefaultTestClientOptions());
    client.captureCheckIn = checkIn => {
      sentSlugs.push(checkIn.monitorSlug);
      return 'check-in-id';
    };
    setCurrentClient(client);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Runs `new CronJob(cronTime, onTick, ..., name)` through the integration and returns the job's `onTick`.
  const createJob = (name: string, onTick: () => void = () => {}, timeZone = 'UTC'): (() => void) => {
    const args: unknown[] = ['0 9 * * *', onTick, null, false, timeZone, null, false, null, false, false, null, name];
    wrapJob(args, {});
    return args[1] as () => void;
  };

  it('does not monitor a job whose Sentry slug is empty', () => {
    const logSpy = vi.spyOn(debug, 'log').mockImplementation(() => undefined);
    createJob('邮件')();

    expect(sentSlugs).toEqual([]);
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('[CronJob] Not monitoring 邮件: Sentry would make'));
  });

  it('monitors neither of two jobs whose names share a Sentry monitor', () => {
    const warnSpy = vi.spyOn(debug, 'warn').mockImplementation(() => undefined);
    const first = createJob('Nightly-Sync');
    createJob('nightly-sync')();
    first();

    expect(sentSlugs).toEqual([]);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('[CronJob] Not monitoring job "Nightly-Sync" and job "nightly-sync"'),
    );
  });

  it('keeps monitoring a job created again with the same onTick', () => {
    const onTick = (): void => {};
    createJob('nightly-sync', onTick)();
    createJob('nightly-sync', onTick)();

    expect(sentSlugs).toEqual(['nightly-sync', 'nightly-sync', 'nightly-sync', 'nightly-sync']);
  });

  it('logs once why it sends no check-ins for a time zone Sentry does not know', () => {
    const logSpy = vi.spyOn(debug, 'log').mockImplementation(() => undefined);
    const onTick = (): void => {};
    createJob('job', onTick, 'Not/AZone');
    createJob('job', onTick, 'Not/AZone');

    expect(logSpy.mock.calls).toEqual([
      ['[CronJob] Not monitoring job: its time zone "Not/AZone" is not an IANA time zone name.'],
    ]);
  });
});
