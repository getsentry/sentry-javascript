import * as SentryCore from '@sentry/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getMonitorConfigOrSkipReason,
  isReadAlikeByNodeCron3,
  isReadAlikeByNodeCron4,
  wrapTask,
} from '../../src/integrations/node-cron';
import { _INTERNAL_resetCronMonitorSlugs } from '../../src/utils/cronMonitorSlug';
import { getDefaultTestClientOptions, TestClient } from '../mocks/client';

describe('isReadAlikeByNodeCron3', () => {
  it.each(['* * * * *', '*/15 * * * *', '0 */2 * * *', '0 8-18/2 * * *', '0 0 9 * * 1-5', '0 9 * * 7', '0 9 * * 0,7'])(
    'is true for %s',
    expression => {
      expect(isReadAlikeByNodeCron3(expression)).toBe(true);
    },
  );

  // node-cron 3 runs these on 2,4,...; 10,12,...; 3,6,...; Sunday-Monday; and every day but Saturday.
  it.each([
    '0 9 */2 * *',
    '0 9-17/2 * * *',
    '0 9 * */3 *',
    '0 9 * * 1-7',
    '0 9 * * 5-7',
    '0 9 * * sat-sun',
    '0 9 * * 6-0',
    '0 9 * * fri-Sun',
    '5/15 * * * *',
    '0,30/15 * * * *',
  ])('is false for %s', expression => {
    expect(isReadAlikeByNodeCron3(expression)).toBe(false);
  });
});

describe('isReadAlikeByNodeCron4', () => {
  it.each(['* * * * *', '0 9 * * 1-5', '0 9 * * sun-tue', '0 9 * * 0,7', '0 9 */2 * *', '0 22-2 * * *'])(
    'is true for %s',
    expression => {
      expect(isReadAlikeByNodeCron4(expression)).toBe(true);
    },
  );

  it.each([
    '0 9 * * sat-sun',
    '0 9 * * 6-0',
    '0 9 * * 6-7',
    '0 9 * * 5-0/2',
    '0 9 * * 1-3,sat-sun',
    '5/15 * * * *',
    '0 9 * * fri/2',
    '0 9 1,10/5 * *',
  ])('is false for %s', expression => {
    expect(isReadAlikeByNodeCron4(expression)).toBe(false);
  });
});

describe('getMonitorConfigOrSkipReason', () => {
  // node-cron 4.6 runs these on the weekend; earlier versions run them every day.
  it.each(['0 9 * * sat-sun', '0 9 * * 6-0'])('sends %s as 6-7 for node-cron 4.6', expression => {
    expect(getMonitorConfigOrSkipReason(expression, 'UTC')).toMatchObject({
      schedule: { type: 'crontab', value: '0 9 * * 6-7' },
    });
  });

  it.each(['0 9 * * sat-sun', '0 9 * * 6-0'])('sends no config for %s before node-cron 4.6', expression => {
    expect(getMonitorConfigOrSkipReason(expression, 'UTC', isReadAlikeByNodeCron4)).toBe(
      `this node-cron version reads its schedule "${expression}" differently than Sentry`,
    );
  });

  it('sends no config for a reversed hour range', () => {
    expect(getMonitorConfigOrSkipReason('0 22-2 * * *', 'UTC')).toBe(
      `Sentry can't express its schedule "0 22-2 * * *"`,
    );
    expect(getMonitorConfigOrSkipReason('0 22-2 * * *', 'UTC', isReadAlikeByNodeCron4)).toBeTypeOf('string');
  });

  it('sends the config for other ranges before node-cron 4.6', () => {
    expect(getMonitorConfigOrSkipReason('0 9 * * mon-fri', 'UTC', isReadAlikeByNodeCron4)).toMatchObject({
      schedule: { type: 'crontab', value: '0 9 * * 1-5' },
    });
  });
});

describe('wrapTask', () => {
  let sentSlugs: string[];

  beforeEach(() => {
    _INTERNAL_resetCronMonitorSlugs();
    sentSlugs = [];
    const client = new TestClient(getDefaultTestClientOptions());
    client.captureCheckIn = checkIn => {
      sentSlugs.push(checkIn.monitorSlug);
      return 'check-in-id';
    };
    SentryCore.setCurrentClient(client);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Runs `createTask(expression, func, { name })` through the integration and returns the task's function.
  const createTask = (name: string, func: () => void = () => {}, expression = '0 9 * * *'): (() => void) => {
    const args: unknown[] = [expression, func, { name, timezone: 'UTC' }];
    wrapTask(args, {});
    return args[1] as () => void;
  };

  it('does not monitor a task whose Sentry slug is empty', () => {
    const logSpy = vi.spyOn(SentryCore.debug, 'log').mockImplementation(() => undefined);
    createTask('邮件')();

    expect(sentSlugs).toEqual([]);
    expect(logSpy).toHaveBeenCalledWith(
      '[NodeCron] Not monitoring 邮件: Sentry would make an empty monitor slug from it, since it keeps only ASCII letters, numbers, - and _.',
    );
  });

  it('monitors neither of two tasks whose names share a Sentry monitor', () => {
    const warnSpy = vi.spyOn(SentryCore.debug, 'warn').mockImplementation(() => undefined);
    const first = createTask('Nightly-Sync');
    first();
    createTask('nightly-sync')();
    first();

    expect(sentSlugs).toEqual(['Nightly-Sync', 'Nightly-Sync']);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('[NodeCron] Not monitoring task "Nightly-Sync" and task "nightly-sync"'),
    );
  });

  it('keeps monitoring a task created again with the same function', () => {
    const func = (): void => {};
    createTask('nightly-sync', func)();
    createTask('nightly-sync', func)();

    expect(sentSlugs).toEqual(['nightly-sync', 'nightly-sync', 'nightly-sync', 'nightly-sync']);
  });

  it('logs once why it sends no check-ins for a schedule Sentry cannot express', () => {
    const logSpy = vi.spyOn(SentryCore.debug, 'log').mockImplementation(() => undefined);
    const func = (): void => {};
    createTask('every-10s', func, '*/10 * * * * *');
    createTask('every-10s', func, '*/10 * * * * *');

    expect(logSpy.mock.calls).toEqual([
      ['[NodeCron] Not monitoring every-10s: Sentry can\'t express its schedule "*/10 * * * * *".'],
    ]);
  });
});
