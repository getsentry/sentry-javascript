import { setTunnelDefaults } from '@sentry/core/server';
import type { NitroModule } from 'nitro/types';
import { setIsNitroDevServer } from './devServer';
import { instrumentServer } from './instruments/instrumentServer';

/**
 * Creates the Nitro module for what only `@sentry/nitro` does next to the shared Sentry Nitro module: the managed
 * tunnel's base path and the dev server's `http.server` spans.
 */
export function createNitroModule(): NitroModule {
  return {
    name: 'sentry-nitro',
    setup: nitro => {
      instrumentServer(nitro);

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
