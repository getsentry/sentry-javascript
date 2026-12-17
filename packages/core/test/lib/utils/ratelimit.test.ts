import { describe, expect, test } from 'vitest';
import type { RateLimits } from '../../../src/utils/ratelimit';
import {
  DEFAULT_RETRY_AFTER,
  disabledUntil,
  isRateLimited,
  parseRetryAfterHeader,
  updateRateLimits,
} from '../../../src/utils/ratelimit';

describe('parseRetryAfterHeader()', () => {
  test('should fallback to 60s when incorrect header provided', () => {
    expect(parseRetryAfterHeader('x')).toEqual(DEFAULT_RETRY_AFTER);
  });

  test('should correctly parse delay-based header', () => {
    expect(parseRetryAfterHeader('1337')).toEqual(1337 * 1000);
  });

  test('should correctly parse date-based header', () => {
    expect(
      parseRetryAfterHeader('Wed, 21 Oct 2015 07:28:13 GMT', new Date('Wed, 21 Oct 2015 07:28:00 GMT').getTime()),
    ).toEqual(13 * 1000);
  });
});

describe('disabledUntil()', () => {
  test('should return 0 when no match', () => {
    expect(disabledUntil({}, 'error')).toEqual(0);
  });

  test('should return matched value', () => {
    expect(disabledUntil({ error: 42 }, 'error')).toEqual(42);
  });

  test('should fallback to `all` category', () => {
    expect(disabledUntil({ all: 42 }, 'error')).toEqual(42);
  });
});

describe('isRateLimited()', () => {
  test('should return false when no match', () => {
    expect(isRateLimited({}, 'error')).toEqual(false);
  });

  test('should return false when matched value is in the past', () => {
    expect(isRateLimited({ error: 10 }, 'error', 42)).toEqual(false);
  });

  test('should return true when matched value is in the future', () => {
    expect(isRateLimited({ error: 50 }, 'error', 42)).toEqual(true);
  });

  test('should fallback to the `all` category when given one is not matched', () => {
    expect(isRateLimited({ all: 10 }, 'error', 42)).toEqual(false);
    expect(isRateLimited({ all: 50 }, 'error', 42)).toEqual(true);
  });

  test.each(['60::key,10:error:key', '10::key,60:error:key'])(
    'enforces the longer global or category limit for %s',
    header => {
      const limits = updateRateLimits(
        {},
        {
          headers: {
            'x-sentry-rate-limits': header,
            'retry-after': null,
          },
        },
        0,
      );

      expect(isRateLimited(limits, 'error', 10_000)).toEqual(true);
      expect(isRateLimited(limits, 'error', 59_999)).toEqual(true);
      expect(isRateLimited(limits, 'error', 60_000)).toEqual(false);
    },
  );
});

describe('updateRateLimits()', () => {
  test('should return same limits when no headers provided', () => {
    const rateLimits: RateLimits = {
      error: 42,
      transaction: 1337,
    };
    const headers = {};
    const updatedRateLimits = updateRateLimits(rateLimits, headers);
    expect(updatedRateLimits).toEqual(rateLimits);
  });

  test('should update the `all` category based on `retry-after` header ', () => {
    const rateLimits: RateLimits = {};
    const headers = {
      'x-sentry-rate-limits': null,
      'retry-after': '42',
    };
    const updatedRateLimits = updateRateLimits(rateLimits, { headers }, 0);
    expect(updatedRateLimits.all).toEqual(42 * 1000);
  });

  test('should update a single category based on `x-sentry-rate-limits` header', () => {
    const rateLimits: RateLimits = {};
    const headers = {
      'retry-after': null,
      'x-sentry-rate-limits': '13:error',
    };
    const updatedRateLimits = updateRateLimits(rateLimits, { headers }, 0);
    expect(updatedRateLimits.error).toEqual(13 * 1000);
  });

  test('should update multiple categories based on `x-sentry-rate-limits` header', () => {
    const rateLimits: RateLimits = {};
    const headers = {
      'retry-after': null,
      'x-sentry-rate-limits': '13:error;transaction',
    };
    const updatedRateLimits = updateRateLimits(rateLimits, { headers }, 0);
    expect(updatedRateLimits.error).toEqual(13 * 1000);
    expect(updatedRateLimits.transaction).toEqual(13 * 1000);
  });

  test('should update multiple categories with different values based on multi `x-sentry-rate-limits` header', () => {
    const rateLimits: RateLimits = {};
    const headers = {
      'retry-after': null,
      'x-sentry-rate-limits': '13:error,15:transaction',
    };
    const updatedRateLimits = updateRateLimits(rateLimits, { headers }, 0);
    expect(updatedRateLimits.error).toEqual(13 * 1000);
    expect(updatedRateLimits.transaction).toEqual(15 * 1000);
  });

  test('should use longest entry from multi `x-sentry-rate-limits` header for a given category', () => {
    const rateLimits: RateLimits = {};
    const headers = {
      'retry-after': null,
      'x-sentry-rate-limits': '15:error,22:error,13:transaction;error',
    };
    const updatedRateLimits = updateRateLimits(rateLimits, { headers }, 0);
    expect(updatedRateLimits.error).toEqual(22 * 1000);
    expect(updatedRateLimits.transaction).toEqual(13 * 1000);
  });

  test('should keep a stored limit when a new one is shorter, and replace it when a new one is longer', () => {
    const rateLimits: RateLimits = { error: 15 * 1000 };
    const shorterHeaders = {
      'retry-after': null,
      'x-sentry-rate-limits': '13:error',
    };
    const longerHeaders = {
      'retry-after': null,
      'x-sentry-rate-limits': '20:error',
    };
    expect(updateRateLimits(rateLimits, { headers: shorterHeaders }, 0).error).toEqual(15 * 1000);
    expect(updateRateLimits(rateLimits, { headers: longerHeaders }, 0).error).toEqual(20 * 1000);
  });

  test('should fallback to `all` if `x-sentry-rate-limits` header is missing a category', () => {
    const rateLimits: RateLimits = {};
    const headers = {
      'retry-after': null,
      'x-sentry-rate-limits': '13',
    };
    const updatedRateLimits = updateRateLimits(rateLimits, { headers }, 0);
    expect(updatedRateLimits.all).toEqual(13 * 1000);
  });

  test('should use 60s default if delay in `x-sentry-rate-limits` header is malformed', () => {
    const rateLimits: RateLimits = {};
    const headers = {
      'retry-after': null,
      'x-sentry-rate-limits': 'x',
    };
    const updatedRateLimits = updateRateLimits(rateLimits, { headers }, 0);
    expect(updatedRateLimits.all).toEqual(60 * 1000);
  });

  test('should preserve limits for categories not in header', () => {
    const rateLimits: RateLimits = {
      error: 1337,
    };
    const headers = {
      'retry-after': null,
      'x-sentry-rate-limits': '13:transaction',
    };
    const updatedRateLimits = updateRateLimits(rateLimits, { headers }, 0);
    expect(updatedRateLimits.error).toEqual(1337);
    expect(updatedRateLimits.transaction).toEqual(13 * 1000);
  });

  test('should give priority to `x-sentry-rate-limits` over `retry-after` header if both provided', () => {
    const rateLimits: RateLimits = {};
    const headers = {
      'retry-after': '42',
      'x-sentry-rate-limits': '13:error',
    };
    const updatedRateLimits = updateRateLimits(rateLimits, { headers }, 0);
    expect(updatedRateLimits.error).toEqual(13 * 1000);
    expect(updatedRateLimits.all).toBeUndefined();
  });

  test('should apply a global rate limit of 60s when no headers are provided on a 429 status code', () => {
    const rateLimits: RateLimits = {};
    const updatedRateLimits = updateRateLimits(rateLimits, { statusCode: 429 }, 0);
    expect(updatedRateLimits.all).toBe(60_000);
  });

  test('should not apply a global rate limit specific headers are provided on a 429 status code', () => {
    const rateLimits: RateLimits = {};
    const headers = {
      'retry-after': null,
      'x-sentry-rate-limits': '13:error',
    };
    const updatedRateLimits = updateRateLimits(rateLimits, { statusCode: 429, headers }, 0);
    expect(updatedRateLimits.error).toEqual(13 * 1000);
    expect(updatedRateLimits.all).toBeUndefined();
  });

  test('should not apply a default rate limit on a non-429 status code', () => {
    const rateLimits: RateLimits = {};
    const updatedRateLimits = updateRateLimits(rateLimits, { statusCode: 200 }, 0);
    expect(updatedRateLimits).toEqual(rateLimits);
  });

  test('should apply a global rate limit with a scope on a 429 status code', () => {
    const rateLimits: RateLimits = {};
    const headers = {
      'retry-after': null,
      'x-sentry-rate-limits': '60::organization',
    };
    const updatedRateLimits = updateRateLimits(rateLimits, { statusCode: 429, headers }, 0);
    expect(updatedRateLimits.all).toEqual(60_000);
  });
});

describe('data category "metric_bucket"', () => {
  test('should add limit for `metric_bucket` category when namespaces contain "custom"', () => {
    const rateLimits: RateLimits = {};
    const headers = {
      'retry-after': null,
      'x-sentry-rate-limits': '42:metric_bucket:::custom',
    };
    const updatedRateLimits = updateRateLimits(rateLimits, { headers }, 0);
    expect(updatedRateLimits.metric_bucket).toEqual(42 * 1000);
  });

  test('should not add limit for `metric_bucket` category when namespaces do not contain "custom"', () => {
    const rateLimits: RateLimits = {};
    const headers = {
      'retry-after': null,
      'x-sentry-rate-limits': '42:metric_bucket:::namespace1;namespace2',
    };
    const updatedRateLimits = updateRateLimits(rateLimits, { headers }, 0);
    expect(updatedRateLimits.metric_bucket).toBeUndefined();
  });

  test('should add limit for `metric_bucket` category when namespaces are empty', () => {
    const rateLimits: RateLimits = {};

    const headers1 = {
      'retry-after': null,
      'x-sentry-rate-limits': '42:metric_bucket', // without semicolon at the end
    };
    const updatedRateLimits1 = updateRateLimits(rateLimits, { headers: headers1 }, 0);
    expect(updatedRateLimits1.metric_bucket).toEqual(42 * 1000);

    const headers2 = {
      'retry-after': null,
      'x-sentry-rate-limits': '42:metric_bucket:organization:quota_exceeded:', // with semicolon at the end
    };
    const updatedRateLimits2 = updateRateLimits(rateLimits, { headers: headers2 }, 0);
    expect(updatedRateLimits2.metric_bucket).toEqual(42 * 1000);
  });
});
