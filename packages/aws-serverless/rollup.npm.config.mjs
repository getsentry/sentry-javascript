import * as fs from 'node:fs';
import { makeBaseNPMConfig, makeNPMConfigVariants } from '@sentry-internal/rollup-utils';
import { defineConfig } from 'rolldown';

// `@sentry/node` and the server packages behind it are dev dependencies, so rolldown copies the parts that this SDK
// uses into its build. Users then install neither their other builds (per-module ESM, flat ESM and CJS) nor their
// source maps, which count towards the 250 MB limit of a Lambda function.
// `@sentry/core` stays a dependency, because `@sentry/bundler-plugins` installs it anyway.
const BUNDLED_FILE = /^(node|opentelemetry|server-runtime-injection|server-utils)\/build\/esm-flat\//;

// With `preserveModules`, each file of a bundled package stays a separate file. The runtime injection needs that:
// `register.js` finds `hook.js` by path, and app bundlers can only drop the vendored parser if it has its own file.
const entryFileNames = info =>
  `${info.name.replace(/^aws-serverless\/src\//, '').replace(BUNDLED_FILE, 'vendored/$1/')}.js`;

const thirdPartyLicensePlugin = {
  name: 'third-party-licenses',
  writeBundle() {
    const licenses = ['server-utils', 'server-runtime-injection'].map(name =>
      fs.readFileSync(`../${name}/build/THIRD-PARTY-LICENSES.txt`, 'utf8'),
    );
    fs.writeFileSync('build/npm/THIRD-PARTY-LICENSES.txt', licenses.join('\n'));
  },
};

// The shims only re-export built files by relative path, so nothing in them is resolved or bundled.
const makeShimConfig = (input, file) => defineConfig({ input, external: /.*/, output: { format: 'esm', file } });

const variants = makeNPMConfigVariants(
  makeBaseNPMConfig({
    // TODO: `awslambda-auto.ts` is a file which the lambda layer uses to automatically init the SDK. Does it need to be
    // in the npm package? Is it possible that some people are using it themselves in the same way the layer uses it (in
    // which case removing it would be a breaking change)? Should it stay here or not?
    entrypoints: [
      'src/index.ts',
      'src/awslambda-auto.ts',
      'src/bundler-plugin/esbuild.ts',
      'src/register.ts',
      'src/server-utils.ts',
      // Not imported by `register.js`, which hands its path to `Module.register()`.
      '@sentry/server-runtime-injection/hook',
    ],
    // packages with bundles have a different build directory structure
    hasBundles: true,
    packageSpecificConfig: {
      platform: 'node',
      // The flat ESM builds are the source for both formats.
      resolve: { conditionNames: ['node', 'import'] },
      plugins: [thirdPartyLicensePlugin],
      output: { exports: 'named', sourcemap: false, entryFileNames },
    },
  }),
);

export default [
  makeShimConfig('src/shims/import-hook.mjs', 'build/import-hook.mjs'),
  makeShimConfig('src/shims/run-lambda-handler.mjs', 'build/npm/run-lambda-handler.mjs'),
  ...variants.map(config =>
    config.output.format === 'esm'
      ? {
          ...config,
          // ESM-only, because it loads the user's handler module with top-level await, which requires es2022.
          input: [...config.input, 'src/run-lambda-handler.ts'],
          transform: { ...config.transform, target: 'es2022' },
        }
      : config,
  ),
];
