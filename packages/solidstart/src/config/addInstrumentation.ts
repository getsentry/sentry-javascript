import { consoleSandbox } from '@sentry/core';
import * as fs from 'fs';
import type { Nitro } from 'nitropack';
import * as path from 'path';
import type { SentrySolidStartPluginOptions } from '../vite/types';
import type { RollupConfig } from './types';
import { wrapServerEntryWithDynamicImport } from './wrapServerEntryWithDynamicImport';

// Nitro presets for hosts that only host static files
export const staticHostPresets = ['github_pages'];
// Nitro presets for hosts that use `server.mjs` as opposed to `index.mjs`
export const serverFilePresets = ['netlify'];

/**
 * Copies the server preload and any external Sentry release asset it imports into the Nitro output.
 */
export async function addInstrumentationFileToBuild(nitro: Nitro): Promise<void> {
  nitro.hooks.hook('close', async () => {
    // Static file hosts have no server component so there's nothing to do
    if (staticHostPresets.includes(nitro.options.preset)) {
      return;
    }

    const buildDir = nitro.options.buildDir;
    const serverDir = nitro.options.output.serverDir;

    try {
      const ssrDir = path.resolve(buildDir, 'build', 'ssr');
      const instrumentSource = path.join(ssrDir, 'instrument.server.js');
      const instrumentDestination = path.resolve(serverDir, 'instrument.server.mjs');
      const preload = await fs.promises.readFile(instrumentSource, 'utf8');

      // Vite can inline the release, in which case there may be no SSR assets directory.
      const releaseAsset = /["']\.\/assets\/(_sentry-release-injection-file-[\w.-]+\.m?js)["']/.exec(preload)?.[1];
      if (releaseAsset) {
        try {
          const assetsServerDir = path.join(serverDir, 'assets');
          await fs.promises.mkdir(assetsServerDir, { recursive: true });
          await fs.promises.copyFile(
            path.join(ssrDir, 'assets', releaseAsset),
            path.join(assetsServerDir, releaseAsset),
          );
        } catch (err) {
          consoleSandbox(() => {
            console.warn('[Sentry SolidStart withSentry] Failed to copy release injection file.', err);
          });
        }
      }

      await fs.promises.copyFile(instrumentSource, instrumentDestination);
      consoleSandbox(() => {
        console.log(`[Sentry SolidStart withSentry] Successfully created ${instrumentDestination}.`);
      });
    } catch (error) {
      consoleSandbox(() => {
        console.warn('[Sentry SolidStart withSentry] Failed to add instrumentation file to build.', error);
      });
    }
  });
}

/**
 * Adds an `instrument.server.mjs` import to the top of the server entry file.
 *
 * This is meant as an escape hatch and should only be used in environments where
 * it's not possible to `--import` the file instead as it comes with a limited
 * tracing experience, only collecting http traces.
 */
export async function addSentryTopImport(nitro: Nitro): Promise<void> {
  nitro.hooks.hook('close', async () => {
    const buildPreset = nitro.options.preset;
    const serverDir = nitro.options.output.serverDir;

    // Static file hosts have no server component so there's nothing to do
    if (staticHostPresets.includes(buildPreset)) {
      return;
    }

    const instrumentationFile = path.resolve(serverDir, 'instrument.server.mjs');
    const serverEntryFileName = serverFilePresets.includes(buildPreset) ? 'server.mjs' : 'index.mjs';
    const serverEntryFile = path.resolve(serverDir, serverEntryFileName);

    try {
      await fs.promises.access(instrumentationFile, fs.constants.F_OK);
    } catch (error) {
      consoleSandbox(() => {
        console.warn(
          `[Sentry SolidStart withSentry] Failed to add \`${instrumentationFile}\` as top level import to \`${serverEntryFile}\`.`,
          error,
        );
      });
      return;
    }

    try {
      const content = await fs.promises.readFile(serverEntryFile, 'utf-8');
      const updatedContent = `import './instrument.server.mjs';\n${content}`;
      await fs.promises.writeFile(serverEntryFile, updatedContent);

      consoleSandbox(() => {
        console.log(
          `[Sentry SolidStart withSentry] Added \`${instrumentationFile}\` as top level import to \`${serverEntryFile}\`.`,
        );
      });
    } catch (error) {
      // oxlint-disable-next-line sdk/no-unsandboxed-console -- build-time output
      console.warn(
        `[Sentry SolidStart withSentry] An error occurred when trying to add \`${instrumentationFile}\` as top level import to \`${serverEntryFile}\`.`,
        error,
      );
    }
  });
}

/**
 * This function modifies the Rollup configuration to include a plugin that wraps the entry file with a dynamic import (`import()`)
 * and adds the Sentry server config with the static `import` declaration.
 *
 * With this, the Sentry server config can be loaded before all other modules of the application.
 * See: https://nodejs.org/api/module.html#enabling
 */
export async function addDynamicImportEntryFileWrapper({
  nitro,
  rollupConfig,
  sentryPluginOptions,
}: {
  nitro: Nitro;
  rollupConfig: RollupConfig;
  sentryPluginOptions: Omit<SentrySolidStartPluginOptions, 'experimental_entrypointWrappedFunctions'> &
    Required<Pick<SentrySolidStartPluginOptions, 'experimental_entrypointWrappedFunctions'>>;
}): Promise<void> {
  // Static file hosts have no server component so there's nothing to do
  if (staticHostPresets.includes(nitro.options.preset)) {
    return;
  }

  const srcDir = nitro.options.srcDir;
  // todo allow other instrumentation paths
  const serverInstrumentationPath = path.resolve(srcDir, 'src', 'instrument.server.ts');

  const instrumentationFileName = sentryPluginOptions.instrumentation
    ? path.basename(sentryPluginOptions.instrumentation)
    : '';

  rollupConfig.plugins.push(
    wrapServerEntryWithDynamicImport({
      serverConfigFileName: sentryPluginOptions.instrumentation
        ? path.join(path.dirname(instrumentationFileName), path.parse(instrumentationFileName).name)
        : 'instrument.server',
      serverEntrypointFileName: sentryPluginOptions.serverEntrypointFileName || nitro.options.preset,
      resolvedServerConfigPath: serverInstrumentationPath,
      entrypointWrappedFunctions: sentryPluginOptions.experimental_entrypointWrappedFunctions,
      debug: sentryPluginOptions.debug,
    }),
  );
}
