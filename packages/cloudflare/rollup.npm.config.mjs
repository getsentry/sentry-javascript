import { makeBaseNPMConfig, makeNPMConfigVariants } from '@sentry-internal/rollup-utils';

export default makeNPMConfigVariants(
  makeBaseNPMConfig({
    entrypoints: [
      'src/index.ts',
      'src/request.ts',
      'src/nitro-entry.ts',
      'src/vite/index.ts',
      'src/orchestrion-diagnostics-channel.ts',
    ],
    packageSpecificConfig: { external: ['cloudflare:workers'] },
  }),
  { splitDevProd: true },
);
