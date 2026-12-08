import { makeBaseNPMConfig, makeNPMConfigVariants, makeOrchestrionLoader } from '@sentry-internal/rollup-utils';

export default [
  ...makeNPMConfigVariants(
    makeBaseNPMConfig({
      // We need to include `instrumentServer.ts` separately because it's only conditionally required, and so rollup
      // doesn't automatically include it when calculating the module dependency tree.
      entrypoints: [
        'src/index.server.ts',
        'src/index.bun.ts',
        'src/index.deno.ts',
        'src/index.client.ts',
        'src/client/index.ts',
        'src/server/index.ts',
        'src/edge/index.ts',
        'src/cloudflare/index.ts',
        'src/config/index.ts',
        'src/tunnel/index.ts',
      ],

      // prevent this internal nextjs code from ending up in our built package (this doesn't happen automatically because
      // the name doesn't match an SDK dependency)
      packageSpecificConfig: {
        external: ['next/router', 'next/constants.js', 'next/headers'],

        output: {
          virtualDirname: '_virtual/core',
        },

        // Next.js and our users are more happy when our client code has the "use client" directive
        plugins: [
          {
            name: 'sentry-internal-add-use-client-directive-to-client-entry-points-plugin-extravaganza',
            banner: chunk => {
              if (
                chunk.isEntry &&
                (chunk.facadeModuleId.endsWith('/src/index.client.ts') ||
                  chunk.facadeModuleId.endsWith('/src/client/index.ts'))
              ) {
                return '"use client";';
              }
            },
          },
        ],
      },
    }),
  ),
  ...makeNPMConfigVariants(
    makeBaseNPMConfig({
      entrypoints: ['src/config/templates/requestAsyncStorageShim.ts'],

      packageSpecificConfig: {
        output: {
          virtualDirname: '_virtual/templates',
          sourcemap: false,
          esModule: false,
          exports: 'named',
        },
      },
    }),
  ),
  ...makeNPMConfigVariants(
    makeBaseNPMConfig({
      entrypoints: ['src/config/loaders/index.ts'],

      packageSpecificConfig: {
        output: {
          virtualDirname: '_virtual/loaders',

          // make it so Rollup calms down about the fact that we're combining default and named exports
          exports: 'named',
        },
      },
    }),
  ),
  ...makeOrchestrionLoader('./build'),
];
