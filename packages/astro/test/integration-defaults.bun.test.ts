import { describe, expect, it } from 'vitest';
import { checkEnabledByDefaultClaims, defaultIntegrationNamesFromInit } from '../../../vite/integration-defaults';
import * as Sentry from '../src/index.bun';

describe('"Enabled by default:" in integration JSDoc', () => {
  it('matches the defaults of @sentry/astro (bun)', async () => {
    const problems = await checkEnabledByDefaultClaims({
      packageDir: 'packages/astro',
      entryFile: 'src/index.bun.ts',
      entryExports: Sentry,
      getDefaultIntegrationNames: defaultIntegrationNamesFromInit(Sentry),
    });

    expect(problems).toEqual([]);
  });
});
