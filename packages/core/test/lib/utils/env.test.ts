import { afterEach, describe, expect, it, vi } from 'vitest';
import { getSDKSource, isBrowserBundle } from '../../../src/utils/env';

describe('isBrowserBundle', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns false when __SENTRY_BROWSER_BUNDLE__ is not defined', () => {
    expect(isBrowserBundle()).toBe(false);
  });

  it.each([
    [true, true],
    [false, false],
    [undefined, false],
  ])('when __SENTRY_BROWSER_BUNDLE__ is %s, returns %s', (value, expected) => {
    vi.stubGlobal('__SENTRY_BROWSER_BUNDLE__', value);

    expect(isBrowserBundle()).toBe(expected);
  });
});

describe('getSDKSource', () => {
  it('returns npm when the CDN build step has not replaced the marker', () => {
    expect(getSDKSource()).toBe('npm');
  });
});
