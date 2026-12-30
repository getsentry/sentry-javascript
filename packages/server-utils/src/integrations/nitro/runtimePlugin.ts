import { getClient } from '@sentry/core';
import { setTunnelDefaults } from '@sentry/core/server';
import type { NitroIntegration } from './captureErrors';
import { captureNitroRequestError } from './captureErrors';
import { instrumentNitroCache } from './instrumentCache';
import { instrumentNitroTasks } from './instrumentTasks';
import type {
  NitroAppLike,
  NitroCacheStorage,
  NitroRuntimeConfigLike,
  NitroTaskRegistry,
  NitroTaskSchedules,
} from './nitroTypes';
import { INTEGRATION_NAME } from './utils';

/**
 * Captures the errors of a Nitro app: the errors that reach Nitro's `error` hook, and the errors that its tasks throw.
 * Also serves the managed tunnel under the app's base path. Runs in the Nitro runtime plugin of `sentryNitro()`;
 * `@sentry/nitro` wires these up itself.
 *
 * Nitro's virtual modules only resolve when Nitro bundles the importing file, and `nitro dev` loads `node_modules`
 * unbundled, so the plugin passes in the task registry from `#nitro/virtual/tasks` and the runtime config instead.
 */
export function setupSentryNitroApp(
  nitroApp: NitroAppLike,
  tasks: NitroTaskRegistry,
  runtimeConfig?: NitroRuntimeConfigLike,
  scheduledTasks?: NitroTaskSchedules,
): void {
  nitroApp.hooks.hook('error', captureNitroRequestError);
  instrumentNitroTasks(tasks, scheduledTasks);

  setTunnelDefaults({ basePath: runtimeConfig?.app?.baseURL });
}

/**
 * Traces Nitro's cache, unless the `storage` option of `nitroIntegration` is off. `sentryNitro()` makes the Nitro build
 * call this with the storage of the cache.
 */
export function instrumentCacheStorage(storage: NitroCacheStorage, driver: string): NitroCacheStorage {
  return instrumentNitroCache(storage, driver, {
    origin: 'auto.cache.nitro',
    isEnabled: () => !!getClient()?.getIntegrationByName<NitroIntegration>(INTEGRATION_NAME)?.isStorageEnabled?.(),
  });
}
