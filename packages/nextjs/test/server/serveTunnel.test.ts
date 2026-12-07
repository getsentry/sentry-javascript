import * as SentryNode from '@sentry/node';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serveTunnelIntegration } from '../../src/server';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('serveTunnelIntegration', () => {
  it.each([
    ['self-hosted', '', 'production', undefined, true],
    ['vercel dev', '1', 'development', undefined, true],
    ['Vercel deployment', '1', 'production', undefined, false],
    ['explicit override on Vercel', '1', 'production', { intercept: true }, true],
  ] as const)('sets interception correctly for %s', (_description, vercel, environment, options, intercept) => {
    vi.stubEnv('VERCEL', vercel);
    vi.stubEnv('VERCEL_ENV', environment);
    const nodeServeTunnelIntegration = vi.spyOn(SentryNode, 'serveTunnelIntegration');

    serveTunnelIntegration(options);

    expect(nodeServeTunnelIntegration).toHaveBeenCalledWith({ intercept });
  });

  it('records the options the user passed, not the interception it decides', () => {
    const integration = serveTunnelIntegration({ allowedDsns: ['https://public@o1.ingest.sentry.io/1'] });

    expect(integration._options).toEqual({ allowedDsns: ['https://public@o1.ingest.sentry.io/1'] });
  });
});
