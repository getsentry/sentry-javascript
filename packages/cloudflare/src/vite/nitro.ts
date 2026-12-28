import { join } from 'node:path';
import { stringifyForCodeInjection } from '@sentry/core';
import {
  createSentryNitroModule,
  isNitroCloudflareWorkerBuild,
  wrapNitroCloudflareEntryPlugin,
} from '@sentry/server-utils/nitro/vite';
import type { NitroLike } from '@sentry/server-utils/nitro/vite';
import type { Plugin } from 'vite';
import { ENV_FALLBACK_OPTIONS_FN, resolveInstrumentFile } from './instrumentFile';

const NITRO_ENTRY_MODULE = '@sentry/cloudflare/nitro-entry';
const OPTIONS_MODULE_ID = 'virtual:sentry-cloudflare-nitro-options';
const RESOLVED_OPTIONS_MODULE_ID = `\0${OPTIONS_MODULE_ID}`;

type ExternalFunction = (id: string, ...args: unknown[]) => boolean | null | undefined | void;
type ExternalOption = string | RegExp | (string | RegExp)[] | ExternalFunction;
type BundlerConfig = { external?: ExternalOption };

type CloudflareNitro = NitroLike & {
  options: { rollupConfig?: BundlerConfig; rolldownConfig?: BundlerConfig };
};

/** Whether the Vite config has Nitro's Vite plugin, whose Worker entry is Nitro's own and not `main` of a config file. */
export function hasNitroVitePlugin(plugins: readonly { name?: string }[] = []): boolean {
  return plugins.some(plugin => plugin.name === 'nitro:main');
}

/**
 * Sets up Sentry in a Nitro app (`nitro/vite`) that is built for Cloudflare Workers. Nitro installs the `nitro`
 * property as a module, which adds error capture and tracing channels. With `wrapEntry`, the plugins also wrap the
 * Worker entry with `withSentry`, with the options from `instrument.server.*` in the
 * Vite root or in `src/`.
 *
 * They do nothing in dev, on other presets, and without Nitro.
 */
export function sentryCloudflareNitroPlugins({ wrapEntry }: { wrapEntry: boolean }): Plugin[] {
  const sentryModule = createSentryNitroModule(
    // `withSentry` sets up the SDK.
    { serverConfigFile: false },
    { installedBy: 'vite', cloudflare: true },
  );

  let workerNitro: NitroLike | undefined;
  let originalEntry: string | undefined;

  const nitroPlugin: Plugin & { nitro: typeof sentryModule } = {
    name: 'sentry-cloudflare-nitro',
    nitro: {
      ...sentryModule,
      setup(nitro: CloudflareNitro) {
        if (/^cloudflare[-_]pages$/.test(nitro.options.preset ?? '') && !nitro.options.dev) {
          nitro.logger.warn(
            '[Sentry] `sentryCloudflareVitePlugin` does not support the `cloudflare_pages` preset of Nitro, so Sentry is off on the server. Use the `cloudflare_module` preset instead.',
          );
        }

        if (isNitroCloudflareWorkerBuild(nitro) && wrapEntry) {
          workerNitro = nitro;
          originalEntry = nitro.options.entry;
          bundleSentryPackages(nitro.options.rollupConfig);
          bundleSentryPackages(nitro.options.rolldownConfig);
        }

        sentryModule.setup(nitro);
      },
    },
  };

  return wrapEntry
    ? [
        nitroPlugin,
        {
          ...wrapNitroCloudflareEntryPlugin({
            // Nitro replaces the entry of an app with a `server.ts` after it installs the modules.
            entry: () => workerNitro?.options.entry,
            originalEntry: () => originalEntry,
            optionsFile: OPTIONS_MODULE_ID,
            wrapperModule: NITRO_ENTRY_MODULE,
          }),
          apply: 'build',
          applyToEnvironment: isNitroEnvironment,
        },
        optionsModulePlugin(),
      ]
    : [nitroPlugin];
}

function isNitroEnvironment({ name }: { name: string }): boolean {
  return name === 'nitro';
}

function optionsModulePlugin(): Plugin {
  let instrumentFile: string | undefined;

  return {
    name: 'sentry-cloudflare-nitro-options',
    apply: 'build',
    applyToEnvironment: isNitroEnvironment,
    configResolved({ root }) {
      // The two places where `sentryTanstackStart` looks, too.
      instrumentFile = (resolveInstrumentFile(root) ?? resolveInstrumentFile(join(root, 'src')))?.replace(/\\/g, '/');
    },
    resolveId: {
      order: 'pre',
      handler: source => (source === OPTIONS_MODULE_ID ? RESOLVED_OPTIONS_MODULE_ID : null),
    },
    load(id) {
      if (id !== RESOLVED_OPTIONS_MODULE_ID) {
        return null;
      }

      return [
        `import { withNitroOptions } from '${NITRO_ENTRY_MODULE}';`,
        instrumentFile
          ? `import userOptions from ${stringifyForCodeInjection(instrumentFile)};`
          : `const userOptions = ${ENV_FALLBACK_OPTIONS_FN};`,
        'export default withNitroOptions(userOptions);',
      ].join('\n');
    },
  };
}

/**
 * Takes the Sentry packages out of the `external` option. A Worker cannot load an external package, and templates such
 * as the one of the TanStack CLI set `external: [/^@sentry\//]` for Node.
 */
function bundleSentryPackages(config: BundlerConfig | undefined): void {
  const external = config?.external;
  if (!config || !external) {
    return;
  }

  if (typeof external === 'function') {
    config.external = (id, ...args) => !id.includes('@sentry/') && external(id, ...args);
    return;
  }

  config.external = (Array.isArray(external) ? external : [external])
    .filter(entry => typeof entry !== 'string' || !entry.startsWith('@sentry/'))
    .map(entry =>
      typeof entry === 'string'
        ? entry
        : new RegExp(`^(?![\\s\\S]*@sentry/)[\\s\\S]*?(?:${entry.source})`, entry.flags),
    );
}
