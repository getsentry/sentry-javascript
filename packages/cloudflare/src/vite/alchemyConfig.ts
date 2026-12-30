import type { ResolvedWorkerConfig } from './wranglerConfig';

// The Vite plugin of Alchemy that holds the build input of the Worker.
const ALCHEMY_OPTIONS_PLUGIN = 'distilled-cloudflare:options';

/**
 * Returns the Worker of an Alchemy app. Alchemy writes no config file and gives the Worker entry to its own
 * Vite plugin in code. That plugin does not have the classes and the bindings of the Worker.
 *
 * Returns `undefined` when `plugins` has no Alchemy plugin with a Worker entry.
 */
export function resolveAlchemyConfig(
  root: string,
  plugins: readonly { name?: string; api?: unknown }[] | undefined,
): ResolvedWorkerConfig | undefined {
  const api = plugins?.find(plugin => plugin.name === ALCHEMY_OPTIONS_PLUGIN)?.api as
    | { input?: () => Record<string, unknown> | undefined }
    | undefined;
  const input = (typeof api?.input === 'function' && api.input()) || {};
  // Without `main` in the Alchemy app, the entry has the name that the framework gave it, such as `server`.
  const entries = Object.values(input);
  const main = input.index ?? (entries.length === 1 ? entries[0] : undefined);
  if (typeof main !== 'string') {
    return undefined;
  }

  return {
    config: {
      main,
      durableObjects: [],
      workflows: [],
      workerEntrypoints: [],
      sameWorkerBindings: [],
      wrapUnlistedClasses: true,
    },
    configDir: root,
  };
}
