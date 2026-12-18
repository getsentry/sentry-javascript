import { describe, expect, it } from 'vitest';
import { checkEnabledByDefaultClaims, defaultIntegrationNamesFromInit } from '../../../vite/integration-defaults';
import * as Sentry from '../src';

describe('"Enabled by default:" in integration JSDoc', () => {
  it('matches the defaults of @sentry/angular', async () => {
    const problems = await checkEnabledByDefaultClaims({
      packageDir: 'packages/angular',
      entryFile: 'src/index.ts',
      entryExports: Sentry,
      getDefaultIntegrationNames: defaultIntegrationNamesFromInit(Sentry),
    });

    expect(problems).toEqual([]);
  });
});
