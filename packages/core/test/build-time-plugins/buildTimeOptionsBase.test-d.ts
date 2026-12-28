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
      applicationKey: envVar,
      release: {
        name: envVar,
        dist: envVar,
        vcsRemote: envVar,
        setCommits: { repo: 'getsentry/sentry', commit: 'abc', previousCommit: envVar },
        deploy: { env: 'production', name: envVar, url: envVar },
      },
    }).toExtend<BuildTimeOptionsBase>();
  });
});
