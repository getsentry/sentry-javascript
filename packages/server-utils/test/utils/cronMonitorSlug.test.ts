import * as SentryCore from '@sentry/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  _INTERNAL_resetCronMonitorSlugs,
  claimMonitorSlug,
  configOrLogSkip,
  logCronSkip,
  toSentrySlug,
} from '../../src/utils/cronMonitorSlug';

beforeEach(() => {
  _INTERNAL_resetCronMonitorSlugs();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('toSentrySlug', () => {
  it.each([
    ['Nightly-Sync', 'nightly-sync'],
    ['nightly.sync', 'nightlysync'],
    ['  report  daily  ', 'report-daily'],
    ['Crème brûlée', 'creme-brulee'],
    ['--_job_--', 'job'],
    [`${'x'.repeat(50)}-a`, 'x'.repeat(50)],
    ['邮件', ''],
    ['задачи', ''],
  ])('turns %j into %j', (monitorSlug, sentrySlug) => {
    expect(toSentrySlug(monitorSlug)).toBe(sentrySlug);
  });
});

describe('claimMonitorSlug', () => {
  it('claims a free monitor', () => {
    expect(claimMonitorSlug('nightly-sync', 'a', 'job "nightly-sync"', 'Test', 'excludeJobs').active).toBe(true);
  });

  it.each(['邮件', '...'])('does not claim %j, which gets an empty Sentry slug, and logs that once', monitorSlug => {
    const logSpy = vi.spyOn(SentryCore.debug, 'log').mockImplementation(() => undefined);

    expect(claimMonitorSlug(monitorSlug, 'a', 'job', 'Test', 'excludeJobs').active).toBe(false);
    expect(claimMonitorSlug(monitorSlug, 'a', 'job', 'Test', 'excludeJobs').active).toBe(false);
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledWith(
      `[Test] Not monitoring ${monitorSlug}: Sentry would make an empty monitor slug from it, since it keeps only ASCII letters, numbers, - and _.`,
    );
  });

  it('lets the same owner claim its monitor again', () => {
    const first = claimMonitorSlug('Nightly-Sync', 'a', 'job "Nightly-Sync"', 'Test', 'excludeJobs');

    expect(claimMonitorSlug('Nightly-Sync', 'a', 'job "Nightly-Sync"', 'Test', 'excludeJobs')).toBe(first);
    expect(first.active).toBe(true);
  });

  it.each([
    ['Nightly-Sync', 'nightly-sync'],
    ['nightly.sync', 'nightlysync'],
    [`${'x'.repeat(50)}-a`, `${'x'.repeat(50)}-b`],
  ])('deactivates both %j and %j, which share a Sentry monitor, and warns once', (firstSlug, secondSlug) => {
    const warnSpy = vi.spyOn(SentryCore.debug, 'warn').mockImplementation(() => undefined);
    const first = claimMonitorSlug(firstSlug, 'a', `job "${firstSlug}"`, 'Test', 'excludeJobs');
    const second = claimMonitorSlug(secondSlug, 'b', `job "${secondSlug}"`, 'Test', 'excludeJobs');

    expect(first.active).toBe(false);
    expect(second.active).toBe(false);
    expect(claimMonitorSlug(firstSlug, 'a', `job "${firstSlug}"`, 'Test', 'excludeJobs').active).toBe(false);
    expect(claimMonitorSlug(secondSlug, 'c', `job "${secondSlug}"`, 'Test', 'excludeJobs').active).toBe(false);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(
      `[Test] Not monitoring job "${firstSlug}" and job "${secondSlug}": both use the Sentry monitor ${toSentrySlug(firstSlug)}. If that monitor exists, it reports missed check-ins until you rename one job or exclude it with excludeJobs.`,
    );
  });

  it('deactivates two names of one owner that share a Sentry monitor', () => {
    vi.spyOn(SentryCore.debug, 'warn').mockImplementation(() => undefined);
    const first = claimMonitorSlug('Nightly-Sync', 'a', 'job "Nightly-Sync"', 'Test', 'excludeJobs');

    expect(claimMonitorSlug('nightly-sync', 'a', 'job "nightly-sync"', 'Test', 'excludeJobs').active).toBe(false);
    expect(first.active).toBe(false);
  });

  it('names the exclude option the integration has, if any', () => {
    const warnSpy = vi.spyOn(SentryCore.debug, 'warn').mockImplementation(() => undefined);
    claimMonitorSlug('a', 1, 'job "a"', 'Test', 'excludeCronJobs');
    claimMonitorSlug('A', 2, 'job "A"', 'Test', 'excludeCronJobs');
    claimMonitorSlug('b', 1, 'job "b"', 'Test', undefined);
    claimMonitorSlug('B', 2, 'job "B"', 'Test', undefined);

    expect(warnSpy.mock.calls.map(([message]) => String(message).replace(/.*until you /, ''))).toEqual([
      'rename one job or exclude it with excludeCronJobs.',
      'rename one job.',
    ]);
  });
});

describe('logCronSkip', () => {
  it('logs each reason once per slug', () => {
    const logSpy = vi.spyOn(SentryCore.debug, 'log').mockImplementation(() => undefined);
    logCronSkip('Test', 'job', 'a reason');
    logCronSkip('Test', 'job', 'a reason');
    logCronSkip('Test', 'job', 'another reason');
    logCronSkip('Test', 'other-job', 'a reason');

    expect(logSpy.mock.calls).toEqual([
      ['[Test] Not monitoring job: a reason.'],
      ['[Test] Not monitoring job: another reason.'],
      ['[Test] Not monitoring other-job: a reason.'],
    ]);
  });

  it('logs at most 100 skips', () => {
    const logSpy = vi.spyOn(SentryCore.debug, 'log').mockImplementation(() => undefined);
    for (let i = 0; i < 150; i++) {
      logCronSkip('Test', `job-${i}`, 'a reason');
    }

    expect(logSpy).toHaveBeenCalledTimes(100);
    expect(logSpy).not.toHaveBeenCalledWith(expect.stringContaining('job-100:'));
  });
});

describe('configOrLogSkip', () => {
  it('returns a config without logging', () => {
    const logSpy = vi.spyOn(SentryCore.debug, 'log').mockImplementation(() => undefined);
    const config = { schedule: { type: 'crontab', value: '* * * * *' } } as const;

    expect(configOrLogSkip('Test', 'job', config)).toBe(config);
    expect(logSpy).not.toHaveBeenCalled();
  });

  it('logs a skip reason and returns undefined', () => {
    const logSpy = vi.spyOn(SentryCore.debug, 'log').mockImplementation(() => undefined);

    expect(configOrLogSkip('Test', 'job', 'a reason')).toBeUndefined();
    expect(logSpy).toHaveBeenCalledWith('[Test] Not monitoring job: a reason.');
  });
});
