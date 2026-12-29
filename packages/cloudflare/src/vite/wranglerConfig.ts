import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { Unstable_Config } from 'wrangler';

/**
 * The slice of the Worker configuration the auto-instrument plugin cares
 * about, read from a wrangler config or from `cloudflare.config.ts`.
 */
export interface WorkerConfig {
  /**
   * The name of the deployed Worker, `<name>-<environment>` for a wrangler environment.
   */
  name?: string;
  /**
   * The `compatibility_date` that selects the workerd behavior of the Worker.
   */
  compatibilityDate?: string;
  /**
   * An absolute path when the Worker entry (`main` in a wrangler config, `entrypoint` in
   * `cloudflare.config.ts`) names a JS or TS file, otherwise the original value (a package
   * export or virtual module) for Vite to resolve.
   */
  main?: string;
  durableObjects: Array<{ name: string; className: string }>;
  workflows: Array<{ name: string; className: string }>;
  /**
   * Named `WorkerEntrypoint` exports of this worker that the config names: the ones this worker
   * binds to itself via a service binding, and the `worker` entries in the `exports` of
   * `cloudflare.config.ts`. A service binding to another worker names an export on a *different*
   * worker, which this build can't wrap.
   */
  workerEntrypoints: string[];
  /**
   * Bindings whose RPC receiver lives in this worker, so this build instruments it. Not deduped by
   * class, two bindings may point at the same class and both names have to be listed.
   */
  sameWorkerBindings: SameWorkerBinding[];
  /**
   * True when no config lists the Durable Objects and Workflows of the Worker. Their classes in the
   * Worker entry are then wrapped by their base class.
   */
  wrapUnlistedClasses?: boolean;
}

export interface ResolvedWorkerConfig {
  config: WorkerConfig;
  /** Not set when no config file describes the Worker. */
  configPath?: string;
  configDir: string;
}

// Same rule as `@cloudflare/vite-plugin`: only these extensions mark `main` as a file path.
export const ENTRY_FILE_REGEX = /\.(?:m?[jt]s|[jt]sx)$/;

// A Durable Object export in one of these states has no class in the Worker anymore.
export const REMOVED_DURABLE_OBJECT_STATES = ['deleted', 'renamed', 'transferred'];

/** Stands in for a class name where a binding targets the module's default export. */
export const DEFAULT_EXPORT = Symbol('defaultExport');

/** The name a binding or an export is known by, either an exported class name or the default export. */
export type ExportName = string | typeof DEFAULT_EXPORT;

export interface SameWorkerBinding {
  bindingName: string;
  className: ExportName;
}

/**
 * Locate and resolve the wrangler configuration via wrangler's own
 * `unstable_readConfig` — the API `@cloudflare/vite-plugin` uses.
 *
 * We only locate the file (probing `wrangler.json`, `.jsonc`, `.toml` inside
 * `root` with wrangler's own precedence, since it discovers from `cwd` rather
 * than an arbitrary root); wrangler then parses it and flattens the active
 * environment (honoring `CLOUDFLARE_ENV`). Durable Object and Workflow
 * bindings are the active environment's, matching what the deployed Worker
 * actually binds.
 *
 * Returns `undefined` when no config file is found or it can't be read/parsed
 * (the caller warns and disables auto-instrumentation rather than failing the
 * whole build).
 */
export async function resolveWranglerConfig(
  root: string,
  explicitPath?: string,
): Promise<ResolvedWorkerConfig | undefined> {
  const configPath = explicitPath
    ? resolve(root, explicitPath)
    : ['wrangler.json', 'wrangler.jsonc', 'wrangler.toml'].map(name => resolve(root, name)).find(existsSync);

  if (!configPath || !existsSync(configPath)) {
    return undefined;
  }

  let raw: Unstable_Config;
  try {
    // Loaded only for a wrangler config: a project on `@cloudflare/vite-plugin` v2 has no `wrangler` installed.
    const { unstable_readConfig } = await import('wrangler');
    // `hideWarnings` keeps wrangler's config diagnostics (e.g. missing DO
    // migrations) out of the Vite build output.
    raw = unstable_readConfig({ config: configPath }, { hideWarnings: true, preserveOriginalMain: true });
  } catch {
    return undefined;
  }

  const resolvedConfigPath = raw.configPath ?? configPath;
  const configDir = dirname(resolvedConfigPath);

  return {
    config: {
      name: raw.name,
      compatibilityDate: raw.compatibility_date,
      main: raw.main && ENTRY_FILE_REGEX.test(raw.main) ? resolve(configDir, raw.main) : raw.main,
      durableObjects: collectDurableObjects(raw),
      workflows: collectClassBindings(raw.workflows),
      workerEntrypoints: collectSelfBoundEntrypoints(raw),
      sameWorkerBindings: collectSameWorkerBindings(raw),
    },
    configPath: resolvedConfigPath,
    configDir,
  };
}

/**
 * Collect named `WorkerEntrypoint` exports the worker binds to itself. A service
 * binding's `entrypoint` normally names an export on the *target* worker, so it
 * is only ours when `service` equals this worker's own `name`. Without a `name`
 * there is nothing to match against, so no entrypoints are derivable.
 */
function collectSelfBoundEntrypoints(raw: Unstable_Config): string[] {
  if (!raw.name) {
    return [];
  }
  const entrypoints = new Set<string>();
  for (const binding of raw.services ?? []) {
    if (binding?.service === raw.name && typeof binding.entrypoint === 'string') {
      entrypoints.add(binding.entrypoint);
    }
  }
  return [...entrypoints];
}

/**
 * Bindings with a `script_name` or naming another worker target a class this build does not wrap,
 * so they are excluded and stay opt-in.
 */
function collectSameWorkerBindings(raw: Unstable_Config): SameWorkerBinding[] {
  const bindings: SameWorkerBinding[] = [];

  for (const binding of raw.durable_objects?.bindings ?? []) {
    if (typeof binding?.name === 'string' && typeof binding.class_name === 'string' && !binding.script_name) {
      bindings.push({ bindingName: binding.name, className: binding.class_name });
    }
  }

  for (const binding of raw.services ?? []) {
    // A service binding is only ours when `service` names this worker; without a `name` none can be.
    if (raw.name && binding?.service === raw.name && typeof binding.binding === 'string') {
      bindings.push({
        bindingName: binding.binding,
        className: typeof binding.entrypoint === 'string' ? binding.entrypoint : DEFAULT_EXPORT,
      });
    }
  }

  return bindings;
}

/**
 * Map wrangler class bindings (Durable Objects, Workflows — same shape) to the
 * `{ name, className }` the transform needs, skipping duplicates and bindings
 * with a `script_name` (those reference a class exported by a *different*
 * worker, so there is nothing to wrap in this worker's entry file).
 */
function collectClassBindings(
  bindings: ReadonlyArray<{ name: string; class_name?: string; script_name?: string }> | undefined,
): Array<{ name: string; className: string }> {
  const result: Array<{ name: string; className: string }> = [];
  const seenClassNames = new Set<string>();
  for (const binding of bindings ?? []) {
    if (typeof binding?.class_name !== 'string' || binding.script_name || seenClassNames.has(binding.class_name)) {
      continue;
    }
    seenClassNames.add(binding.class_name);
    result.push({ name: binding.name, className: binding.class_name });
  }
  return result;
}

/**
 * The Durable Object classes of this worker: the classes of its bindings, and the classes that only
 * `migrations` or `exports` declare. `ctx.exports` reaches those without a binding.
 */
function collectDurableObjects(raw: Unstable_Config): Array<{ name: string; className: string }> {
  const result = collectClassBindings(raw.durable_objects?.bindings);
  const classNames = new Set<string>();

  for (const migration of raw.migrations ?? []) {
    for (const className of [...(migration.new_classes ?? []), ...(migration.new_sqlite_classes ?? [])]) {
      classNames.add(className);
    }
    for (const { from, to } of migration.renamed_classes ?? []) {
      classNames.delete(from);
      classNames.add(to);
    }
    for (const { to } of migration.transferred_classes ?? []) {
      classNames.add(to);
    }
    for (const className of migration.deleted_classes ?? []) {
      classNames.delete(className);
    }
  }

  for (const [exportName, entry] of Object.entries(raw.exports ?? {})) {
    if (entry.type === 'durable-object' && !(entry.state && REMOVED_DURABLE_OBJECT_STATES.includes(entry.state))) {
      classNames.add(exportName);
    }
  }

  for (const className of classNames) {
    if (!result.some(durableObject => durableObject.className === className)) {
      result.push({ name: className, className });
    }
  }

  return result;
}
