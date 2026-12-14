import { setTunnelDefaults } from '@sentry/core/server';
import { captureNitroRequestError } from './captureErrors';
import { instrumentNitroTasks } from './instrumentTasks';
import type { NitroAppLike, NitroRuntimeConfigLike, NitroTaskRegistry } from './nitroTypes';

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
): void {
  nitroApp.hooks.hook('error', captureNitroRequestError);
  instrumentNitroTasks(tasks);

  // Nitro serves the app under `baseURL`, unless a framework serves it under another prefix: `@sentry/solidstart`
  // sets `sentryTunnelBasePath` to Vite's `base`.
  setTunnelDefaults({ basePath: runtimeConfig?.sentryTunnelBasePath || runtimeConfig?.app?.baseURL });
}
