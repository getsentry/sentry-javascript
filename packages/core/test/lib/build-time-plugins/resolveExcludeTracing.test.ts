import { describe, expect, it } from 'vitest';
import { resolveExcludeTracing } from '../../../src/build-time-plugins/resolveExcludeTracing';

describe('resolveExcludeTracing', () => {
  it.each([
    [undefined, { client: false, server: false }],
    [false, { client: false, server: false }],
    [true, { client: true, server: true }],
    [{}, { client: false, server: false }],
    [{ client: true }, { client: true, server: false }],
    [{ server: true }, { client: false, server: true }],
    [
      { client: true, server: false },
      { client: true, server: false },
    ],
    [
      { client: true, server: true },
      { client: true, server: true },
    ],
  ])('resolves %j to %j', (excludeTracing, expected) => {
    expect(resolveExcludeTracing(excludeTracing)).toEqual(expected);
  });
});
