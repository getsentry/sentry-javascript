import { setTunnelDefaults } from '@sentry/core/server';
import type { NitroModule } from 'nitro/types';
import type { SentryNitroOptions } from './config';
import { setIsNitroDevServer } from './devServer';
import { instrumentServer } from './instruments/instrumentServer';
import { setupSourceMaps } from './sourceMaps';

/**
 * Creates a Nitro module to setup the Sentry SDK.
 */
export function createNitroModule(sentryOptions?: SentryNitroOptions, sentryEnabledSourcemaps?: boolean): NitroModule {
  return {
    name: 'sentry',
    setup: nitro => {
      instrumentServer(nitro);
      setupSourceMaps(nitro, sentryOptions, sentryEnabledSourcemaps);

      // In dev, this process runs the dev server (Vite's for `vite dev`), which takes each request before Nitro handles
      // it. The SDK `--import` sets up its client, and the runtime plugin only reaches the client where Nitro runs.
      if (nitro.options.dev) {
        // These runners run Nitro in a worker that the `--import` sets up too, and that traces each request.
        // The `self` runner runs it in this process instead.
        const runner = nitro.options.devServer?.runner || process.env.NITRO_DEV_RUNNER || 'node-worker';
        if (runner === 'node-worker' || runner === 'node-process') {
          setIsNitroDevServer();
        }

        // Nitro fills `app.baseURL` from `baseURL`, unless a framework such as `@sentry/solidstart` set it.
        const app = nitro.options.runtimeConfig.app as { baseURL?: string } | undefined;
        setTunnelDefaults({ basePath: app?.baseURL || nitro.options.baseURL });
      }
    },
  };
}
