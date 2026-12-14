import { setTunnelDefaults } from '@sentry/core/server';
import { definePlugin } from 'nitro';
import { useRuntimeConfig } from 'nitro/runtime-config';

export default definePlugin(() => {
  // The runtime answers managed tunnel requests under the app's base path.
  const runtimeConfig = useRuntimeConfig() as { app?: { baseURL?: string } };
  setTunnelDefaults({ basePath: runtimeConfig.app?.baseURL });
});
