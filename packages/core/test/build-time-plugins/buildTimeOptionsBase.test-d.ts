import { describe, expectTypeOf, it } from 'vitest';
import type { BuildTimeOptionsBase } from '../../src';

// This file is checked with `exactOptionalPropertyTypes`, see `tsconfig.test-d.json`.
describe('BuildTimeOptionsBase', () => {
  it('accepts environment variables that can be unset', () => {
    const envVar = process.env.SENTRY_AUTH_TOKEN;

    expectTypeOf({
      org: envVar,
      project: envVar,
      authToken: envVar,
      sentryUrl: envVar,
      release: { name: envVar, dist: envVar, vcsRemote: envVar },
    }).toExtend<BuildTimeOptionsBase>();
  });
});
