import { describe, expect, it } from 'vitest';
import { checkEnabledByDefaultClaims, defaultIntegrationNamesFromInit } from '../../../vite/integration-defaults';
import * as Sentry from '../src/index';

describe('"Enabled by default:" in integration JSDoc', () => {
  it('matches the defaults of @sentry/nitro', async () => {
    const problems = await checkEnabledByDefaultClaims({
      packageDir: 'packages/nitro',
      entryFile: 'src/index.ts',
      entryExports: Sentry,
      getDefaultIntegrationNames: defaultIntegrationNamesFromInit(Sentry),
    });

    expect(problems).toEqual([]);
  });
});
