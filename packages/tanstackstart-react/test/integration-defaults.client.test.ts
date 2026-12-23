import { describe, expect, it } from 'vitest';
import { checkEnabledByDefaultClaims, defaultIntegrationNamesFromInit } from '../../../vite/integration-defaults';
import * as Sentry from '../src/index.client';

describe('"Enabled by default:" in integration JSDoc', () => {
  it('matches the defaults of @sentry/tanstackstart-react (client)', async () => {
    const problems = await checkEnabledByDefaultClaims({
      packageDir: 'packages/tanstackstart-react',
      entryFile: 'src/index.client.ts',
      entryExports: Sentry,
      getDefaultIntegrationNames: defaultIntegrationNamesFromInit(Sentry),
    });

    expect(problems).toEqual([]);
  });
});
