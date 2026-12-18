import { describe, expect, it } from 'vitest';
import { checkEnabledByDefaultClaims, defaultIntegrationNamesFromInit } from '../../../vite/integration-defaults';
import * as Sentry from '../src/index.node';

describe('"Enabled by default:" in integration JSDoc', () => {
  it('matches the defaults of @sentry/hono (node)', async () => {
    const problems = await checkEnabledByDefaultClaims({
      packageDir: 'packages/hono',
      entryFile: 'src/index.node.ts',
      entryExports: Sentry,
      getDefaultIntegrationNames: defaultIntegrationNamesFromInit(Sentry),
    });

    expect(problems).toEqual([]);
  });
});
