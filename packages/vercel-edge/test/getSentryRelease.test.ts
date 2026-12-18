import { GLOBAL_OBJ } from '@sentry/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getSentryRelease } from '../src/sdk';

const globalWithRelease = GLOBAL_OBJ as { SENTRY_RELEASE?: { id?: string } };

afterEach(() => {
  vi.unstubAllEnvs();
  delete globalWithRelease.SENTRY_RELEASE;
});

describe('getSentryRelease', () => {
  it('prefers SENTRY_RELEASE over the injected release and commit env vars', () => {
    vi.stubEnv('SENTRY_RELEASE', 'env-release');
    vi.stubEnv('VERCEL_GIT_COMMIT_SHA', 'vercel-commit-sha');
    globalWithRelease.SENTRY_RELEASE = { id: 'injected-release' };

    expect(getSentryRelease('fallback')).toBe('env-release');
  });

  it('prefers the release injected by the bundler plugin over commit env vars', () => {
    vi.stubEnv('SENTRY_RELEASE', '');
    vi.stubEnv('VERCEL_GIT_COMMIT_SHA', 'vercel-commit-sha');
    globalWithRelease.SENTRY_RELEASE = { id: 'injected-release' };

    expect(getSentryRelease('fallback')).toBe('injected-release');
  });
});
