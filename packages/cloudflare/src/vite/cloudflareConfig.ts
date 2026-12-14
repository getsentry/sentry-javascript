import { existsSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { DEFAULT_EXPORT, ENTRY_FILE_REGEX, type ResolvedWorkerConfig, type SameWorkerBinding } from './wranglerConfig';

/** The part of a parsed `cloudflare.config.ts` that the auto-instrument plugin reads. */
interface CloudflareConfig {
  worker?: {
    name?: string;
    compatibilityDate?: string;
    /** An absolute path for a relative `cf-worker` import, otherwise the specifier of the import or a plain string. */
    entrypoint?: string;
    /** Keyed by the export name, `default` for the default export. `name` is the name of a Workflow. */
    exports?: Record<string, { type: string; state?: string; name?: string }>;
    /** Keyed by the binding name. `worker` is the name of the Worker that exports `exportName`. */
    env?: Record<string, { type: string; worker?: string; exportName?: string }>;
  };
}

// A Durable Object export in one of these states has no class in the Worker anymore.
const REMOVED_DURABLE_OBJECT_STATES = ['deleted', 'renamed', 'transferred'];

// In the order of Vite's default `resolve.extensions`.
const ENTRY_FILE_EXTENSIONS = ['.mjs', '.js', '.mts', '.ts', '.jsx', '.tsx'];

/**
 * Returns the absolute path of the entry file when `entrypoint` names one, otherwise `entrypoint`
 * (a package export or virtual module) for Vite to resolve.
 */
function resolveEntryFile(root: string, entrypoint: string | undefined): string | undefined {
  if (entrypoint && ENTRY_FILE_REGEX.test(entrypoint)) {
    return resolve(root, entrypoint);
  }
  if (!entrypoint || !isAbsolute(entrypoint)) {
    return entrypoint;
  }
  // `import * as entrypoint from './src'` gives the path of a folder, or of a file without its extension.
  return (
    [entrypoint, join(entrypoint, 'index')]
      .flatMap(path => ENTRY_FILE_EXTENSIONS.map(extension => `${path}${extension}`))
      .find(existsSync) ?? entrypoint
  );
}

/**
 * Reads `cloudflare.config.ts`, the config file of `@cloudflare/vite-plugin` v2, with the loader
 * of `@cloudflare/config`, which the plugin uses too.
 *
 * Returns `undefined` when `root` has no such file, and throws when the loader or the file fails
 * to load.
 */
export async function resolveCloudflareConfig(
  root: string,
  mode: string | undefined,
): Promise<ResolvedWorkerConfig | undefined> {
  const configPath = resolve(root, 'cloudflare.config.ts');
  if (!existsSync(configPath)) {
    return undefined;
  }

  const { loadAndParseConfig } = await import('@cloudflare/config');
  const { config }: { config: CloudflareConfig } = await loadAndParseConfig(configPath, {
    mode,
    // Cloudflare tooling sets this for a Preview build, and the plugin evaluates the config with it.
    isPreview: process.env.CLOUDFLARE_PREVIEW_BUILD === 'true',
  });
  const { name, compatibilityDate, entrypoint, exports = {}, env = {} } = config.worker ?? {};

  const durableObjects: ResolvedWorkerConfig['config']['durableObjects'] = [];
  const workflows: ResolvedWorkerConfig['config']['workflows'] = [];
  const workerEntrypoints = new Set<string>();
  for (const [exportName, { type, state, name: workflowName }] of Object.entries(exports)) {
    if (type === 'durable-object' && !(state && REMOVED_DURABLE_OBJECT_STATES.includes(state))) {
      durableObjects.push({ name: exportName, className: exportName });
    } else if (type === 'workflow') {
      workflows.push({ name: workflowName ?? exportName, className: exportName });
    } else if (type === 'worker' && exportName !== 'default') {
      workerEntrypoints.add(exportName);
    }
  }

  const sameWorkerBindings: SameWorkerBinding[] = [];
  for (const [bindingName, { type, worker, exportName }] of Object.entries(env)) {
    // A binding to another Worker targets an export that this build does not wrap.
    if (!name || worker !== name) {
      continue;
    }
    if (type === 'durable-object' && exportName) {
      sameWorkerBindings.push({ bindingName, className: exportName });
    } else if (type === 'worker') {
      sameWorkerBindings.push({ bindingName, className: exportName ?? DEFAULT_EXPORT });
      if (exportName) {
        workerEntrypoints.add(exportName);
      }
    }
  }

  return {
    config: {
      name,
      compatibilityDate,
      main: resolveEntryFile(root, entrypoint),
      durableObjects,
      workflows,
      workerEntrypoints: [...workerEntrypoints],
      sameWorkerBindings,
    },
    configPath,
    configDir: root,
  };
}
