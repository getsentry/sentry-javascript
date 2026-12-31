import { describe, expect, it } from 'vitest';
import { checkEnabledByDefaultClaims, defaultIntegrationNamesFromInit } from '../../../vite/integration-defaults';
import * as Sentry from '../src/index.server';

describe('"Enabled by default:" in integration JSDoc', () => {
  it('matches the defaults of @sentry/react-router (server)', async () => {
    const problems = await checkEnabledByDefaultClaims({
      packageDir: 'packages/react-router',
      entryFile: 'src/index.server.ts',
      entryExports: Sentry,
      getDefaultIntegrationNames: defaultIntegrationNamesFromInit(Sentry),
    });

    expect(problems).toEqual([]);
  });
});
