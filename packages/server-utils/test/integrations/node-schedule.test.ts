import type { MonitorConfig } from '@sentry/core';
import { debug, setCurrentClient } from '@sentry/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  beforeSchedule,
  getMonitorConfigOrSkipReason,
  isOneOffSpec,
  onSchedule,
} from '../../src/integrations/node-schedule';
import { _INTERNAL_resetCronMonitorSlugs } from '../../src/utils/cronMonitorSlug';
import { getDefaultTestClientOptions, TestClient } from '../mocks/client';

beforeEach(() => {
  _INTERNAL_resetCronMonitorSlugs();
});

describe('isOneOffSpec', () => {
  it.each([
    ['a Date', new Date()],
    ['a timestamp', 1_793_527_200_000],
    ['a date string', '2026-11-01T10:00:00Z'],
    ['a long date string', 'Sun Nov 01 2026 10:00:00 GMT+0000'],
    ['a Date rule', { rule: new Date(), tz: 'UTC' }],
  ])('is true for %s', (_, spec) => {
    expect(isOneOffSpec(spec)).toBe(true);
  });

  it.each([
    ['a cron string', '0 9 * * *'],
    ['a cron with names', '0 9 * jan mon-fri'],
    ['a cron with seconds', '*/10 * * * * *'],
    ['a nickname', '@daily'],
    ['a cron rule', { rule: '0 9 * * *', tz: 'UTC' }],
    ['a recurrence rule', { hour: 3, minute: 0 }],
  ])('is false for %s', (_, spec) => {
    expect(isOneOffSpec(spec)).toBe(false);
  });
});

describe('getMonitorConfigOrSkipReason', () => {
  it('sends a cron rule with its time zone', () => {
    expect(getMonitorConfigOrSkipReason({ rule: '30 9 * * 1-5', tz: 'Europe/Vienna' })).toEqual({
      schedule: { type: 'crontab', value: '30 9 * * 1-5' },
      timezone: 'Europe/Vienna',
    });
  });

  it('drops a fixed second', () => {
    expect(getMonitorConfigOrSkipReason({ rule: '0 30 9 * * *', tz: 'UTC' })).toMatchObject({
      schedule: { type: 'crontab', value: '30 9 * * *' },
    });
  });

  it.each([
    ['a sub-minute cron', '*/10 * * * * *'],
    ['a rule with a start', { rule: '0 9 * * *', start: Date.now() + 1000 }],
    ['a rule with an end', { rule: '0 9 * * *', end: Date.now() + 1000 }],
    ['a recurrence rule', { hour: 3, minute: 0 }],
    ['a UTC offset', { rule: '0 9 * * *', tz: '+02:00' }],
  ])('is a skip reason for %s', (_, spec) => {
    expect(getMonitorConfigOrSkipReason(spec)).toBeTypeOf('string');
  });
});

describe('job.schedule', () => {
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

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const createJob = (name = 'my-job', func: unknown = () => {}) => {
    let pending = false;
    return {
      name,
      job: func,
      nextInvocation: () => (pending ? new Date() : null),
      schedule(spec: unknown) {
        const change = { arguments: [spec], self: this, result: undefined as unknown };
        beforeSchedule(change, { excludeJobs: ['excluded-job'] });
        change.result = spec !== 'not a spec';
        pending ||= change.result === true;
        onSchedule(change);
        return change.result;
      },
      reschedule(spec: unknown) {
        pending = false;
        return this.schedule(spec);
      },
      run() {
        (this.job as () => void)();
      },
    };
  };

  it('sends the schedule of a named job', () => {
    const job = createJob();
    job.schedule({ rule: '30 9 * * 1-5', tz: 'UTC' });
    job.run();

    expect(sentConfigs[0]).toEqual({ schedule: { type: 'crontab', value: '30 9 * * 1-5' }, timezone: 'UTC' });
  });

  it.each([
    ['an unnamed job', createJob('<Anonymous Job 1 2026-10-28T00:00:00.000Z>'), '0 9 * * *'],
    ['an excluded job', createJob('excluded-job'), '0 9 * * *'],
    ['a one-off job', createJob(), new Date(Date.now() + 86_400_000)],
    ['a job with a recurrence rule', createJob(), { hour: 3, minute: 0 }],
  ])('does not monitor %s', (_, job, spec) => {
    job.schedule(spec);
    job.run();

    expect(sentConfigs).toEqual([]);
  });

  it('wraps the job once and sends the new schedule after a reschedule', () => {
    const job = createJob();
    job.schedule('0 9 * * *');
    const wrapped = job.job;
    job.reschedule({ rule: '30 10 * * 1-5', tz: 'UTC' });
    job.run();

    expect(job.job).toBe(wrapped);
    expect(sentConfigs).toHaveLength(2);
    expect(sentConfigs[0]).toEqual({ schedule: { type: 'crontab', value: '30 10 * * 1-5' }, timezone: 'UTC' });
  });

  it('stops checking in after a reschedule to a spec it cannot convert', () => {
    const job = createJob();
    job.schedule('0 9 * * *');
    job.reschedule({ hour: 3, minute: 0 });
    job.run();

    expect(sentConfigs).toEqual([]);
  });

  it('keeps the old schedule when the reschedule fails', () => {
    const job = createJob();
    job.schedule('0 9 * * *');
    job.reschedule('not a spec');
    job.run();

    expect(sentConfigs[0]?.schedule).toEqual({ type: 'crontab', value: '0 9 * * *' });
  });

  it('stops checking in when a second schedule adds to the first', () => {
    const job = createJob();
    job.schedule('0 9 * * *');
    job.schedule('0 18 * * *');
    job.run();

    expect(sentConfigs).toEqual([]);
  });

  it('does not monitor a job whose Sentry slug is empty', () => {
    const logSpy = vi.spyOn(debug, 'log').mockImplementation(() => undefined);
    const job = createJob('邮件');
    job.schedule('0 9 * * *');
    job.run();

    expect(sentConfigs).toEqual([]);
    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining('[NodeSchedule] Not monitoring 邮件: Sentry would make'),
    );
  });

  it('monitors neither of two jobs whose names share a Sentry monitor', () => {
    const warnSpy = vi.spyOn(debug, 'warn').mockImplementation(() => undefined);
    const first = createJob('Nightly-Sync');
    const second = createJob('nightly-sync');
    first.schedule('0 9 * * *');
    second.schedule('0 9 * * *');
    first.run();
    second.run();

    expect(sentConfigs).toEqual([]);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('[NodeSchedule] Not monitoring job "Nightly-Sync" and job "nightly-sync"'),
    );
  });

  it('keeps monitoring a job scheduled again under the same name with the same function', () => {
    const func = (): void => {};
    createJob('nightly-sync', func).schedule('0 9 * * *');
    const again = createJob('nightly-sync', func);
    again.schedule('0 9 * * *');
    again.run();

    expect(sentConfigs).toHaveLength(2);
  });

  it('logs once why a job with a recurrence rule sends no check-ins', () => {
    const logSpy = vi.spyOn(debug, 'log').mockImplementation(() => undefined);
    const job = createJob();
    job.schedule({ hour: 3, minute: 0 });
    job.reschedule({ hour: 3, minute: 0 });

    expect(logSpy.mock.calls).toEqual([
      ["[NodeSchedule] Not monitoring my-job: Sentry can't express a recurrence rule."],
    ]);
  });
});
