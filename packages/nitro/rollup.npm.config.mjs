import { makeBaseNPMConfig, makeNPMConfigVariants, makeOrchestrionLoader } from '@sentry-internal/rollup-utils';

export default [
  ...makeNPMConfigVariants(
    makeBaseNPMConfig({
      entrypoints: ['src/index.ts'],
      packageSpecificConfig: {
        external: [/^nitro/, /^srvx/, /^@sentry\/opentelemetry/],
      },
    }),
    { emitCjs: false },
  ),
  ...makeOrchestrionLoader('./build'),
];
