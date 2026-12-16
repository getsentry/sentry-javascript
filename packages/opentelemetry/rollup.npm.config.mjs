import { makeBaseNPMConfig, makeEsmVariantsFlat, makeNPMConfigVariants, plugins } from '@sentry-internal/rollup-utils';

export default makeEsmVariantsFlat(
  makeNPMConfigVariants(
    makeBaseNPMConfig({
      entrypoints: ['src/index.ts'],
      packageSpecificConfig: {
        plugins: [plugins.makeOmitSourcesContentPlugin()],
        output: {
          // set exports to 'named' or 'auto' so that rollup doesn't warn
          exports: 'named',
          // set preserveModules to false because we want to bundle everything into one file.
          preserveModules: false,
        },
      },
    }),
  ),
);
