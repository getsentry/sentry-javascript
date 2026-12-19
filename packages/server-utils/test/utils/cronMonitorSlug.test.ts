import * as SentryCore from '@sentry/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isMonitorSlugUsable } from '../../src/utils/cronMonitorSlug';

describe('isMonitorSlugUsable', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Each row uses its own slugs, since the helper remembers them for the whole file.
  it.each<[string, Array<[string, string?]>, boolean[]]>([
    ['an empty Sentry slug', [['邮件'], ['...']], [false, false]],
    ['names that differ only in case', [['Nightly-Sync'], ['nightly-sync']], [true, false]],
    ['the same name again', [['report'], ['report']], [true, true]],
    [
      'the same key again',
      [
        ['queue-job', 'a'],
        ['queue-job', 'a'],
      ],
      [true, true],
    ],
    [
      'another key with the same slug',
      [
        ['cleanup', 'a'],
        ['cleanup', 'b'],
      ],
      [true, false],
    ],
    [
      'names that match in their first 50 characters',
      [[`${'x'.repeat(50)}-a`], [`${'x'.repeat(50)}-b`]],
      [true, false],
    ],
    ['leading and trailing dashes', [['-backup-'], ['backup']], [true, false]],
  ])('handles %s', (_, calls, expected) => {
    vi.spyOn(SentryCore.debug, 'warn').mockImplementation(() => undefined);
    expect(calls.map(([slug, key]) => isMonitorSlugUsable(slug, key))).toEqual(expected);
  });

  it('warns once per job it rejects', () => {
    const warnSpy = vi.spyOn(SentryCore.debug, 'warn').mockImplementation(() => undefined);
    isMonitorSlugUsable('Sync');
    isMonitorSlugUsable('SYNC');
    isMonitorSlugUsable('SYNC');

    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Not monitoring SYNC'));
  });
});
