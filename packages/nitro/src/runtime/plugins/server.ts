import { setTunnelDefaults } from '@sentry/core/server';
import { instrumentNitroTasks } from '@sentry/server-utils';
import { definePlugin } from 'nitro';
import { useRuntimeConfig } from 'nitro/runtime-config';
// @ts-expect-error - This is a virtual module
import { tasks } from '#nitro/virtual/tasks';
import { captureErrorHook } from '../hooks/captureErrorHook';

export default definePlugin(nitroApp => {
  nitroApp.hooks.hook('error', captureErrorHook);
  instrumentNitroTasks(tasks);

  // The runtime answers managed tunnel requests under the app's base path.
  const runtimeConfig = useRuntimeConfig() as { app?: { baseURL?: string } };
  setTunnelDefaults({ basePath: runtimeConfig.app?.baseURL });
});
