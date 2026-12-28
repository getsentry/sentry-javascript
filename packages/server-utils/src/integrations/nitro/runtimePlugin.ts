import { setTunnelDefaults } from '@sentry/core/server';
import { captureNitroRequestError } from './captureErrors';
import { instrumentNitroCache } from './instrumentCache';
import { instrumentNitroTasks } from './instrumentTasks';
import type { NitroAppLike, NitroCache, NitroRuntimeConfigLike, NitroTaskRegistry } from './nitroTypes';

/**
 * Captures the errors of a Nitro app: the errors that reach Nitro's `error` hook, and the errors that its tasks throw.
 * Also serves the managed tunnel under the app's base path, and traces Nitro's cache when it isn't in unstorage. Runs in
 * the Nitro runtime plugin of `sentryNitro()`; `@sentry/nitro` wires these up itself.
 *
 * Nitro's virtual modules only resolve when Nitro bundles the importing file, and `nitro dev` loads `node_modules`
 * unbundled, so the plugin passes in the task registry from `#nitro/virtual/tasks` and the runtime config instead.
 */
export function setupSentryNitroApp(
  nitroApp: NitroAppLike,
  tasks: NitroTaskRegistry,
  runtimeConfig?: NitroRuntimeConfigLike,
  cache?: NitroCache,
): void {
  nitroApp.hooks.hook('error', captureNitroRequestError);
  instrumentNitroTasks(tasks);

  if (cache) {
    instrumentNitroCache(cache);
  }

  setTunnelDefaults({ basePath: runtimeConfig?.app?.baseURL });
}
