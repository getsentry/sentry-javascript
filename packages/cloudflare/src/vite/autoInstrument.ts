import { basename, dirname, isAbsolute, resolve } from 'node:path';
import {
  createTransformPlugin,
  type PluginContextLike,
  type RewriteRule,
  type RuleContext,
  type TransformPlugin,
} from '@sentry/bundler-plugins/rewriter';
import { createIdResolver, type ResolvedConfig } from 'vite';
import { collectAgentCandidates, detectAgentClasses, detectExportedClasses, durableObjectNames } from './agentClass';
import { resolveAlchemyConfig } from './alchemyConfig';
import { buildOptionsImport, ENV_FALLBACK_OPTIONS_FN, resolveInstrumentFile } from './instrumentFile';
import { applyAutoInstrumentTransforms, type BaseNode, type ClassWrapperKind, type ProgramBody } from './transform';
import { resolveCloudflareConfig } from './cloudflareConfig';
import { voidWorkflowExports } from './voidEntry';
import { type ResolvedWorkerConfig, resolveWranglerConfig, type WorkerConfig } from './wranglerConfig';

// Vite normalizes module IDs to posix separators even on Windows, while
// `path.resolve` yields backslashes there — normalize before comparing.
function normalizePath(path: string): string {
  return path.replace(/\\/g, '/');
}

// Extensions the entry-module match may tolerate swapping (e.g. wrangler's
// `main` says `.ts` but the served module is `.js`). Anything else — `.css`,
// `.html`, … — sharing the entry's basename must never be treated as the entry.
const JS_EXTENSION_REGEX = /\.[cm]?[jt]sx?$/;

// Re-exports everything the generated code uses, and adds the Next.js span handling and OpenTelemetry context.
const NEXTJS_CLOUDFLARE_MODULE = '@sentry/nextjs/cloudflare';

// `@cloudflare/vite-plugin` loads the Worker from this module. `resolveId` prefixes it with `\0`.
const CLOUDFLARE_WORKER_ENTRY_ID = 'virtual:cloudflare/worker-entry';

// The wrangler config that Void generates in the root of a native Void app.
const VOID_WRANGLER_CONFIG = '.void-wrangler.jsonc';

/**
 * Whether `@sentry/nextjs/cloudflare` resolves from `importer`. Vite throws instead of returning `null` when
 * `@sentry/nextjs` is installed in a version without that entry.
 */
async function resolvesNextjsCloudflare(plugin: PluginContextLike | undefined, importer: string): Promise<boolean> {
  try {
    return !!(await plugin?.resolve?.(NEXTJS_CLOUDFLARE_MODULE, importer));
  } catch {
    return false;
  }
}

function isCloudflareWorkerEntry(id: string): boolean {
  const bare = (id.charCodeAt(0) === 0 ? id.slice(1) : id).replace(/[?#].*$/, '');
  return bare === CLOUDFLARE_WORKER_ENTRY_ID;
}

/**
 * Exported names of the `export { A, B }` statements of a module, without `default`. With `reexportsOnly`,
 * only the statements with a `from` clause count.
 */
function specifierExports(ast: ProgramBody, reexportsOnly: boolean): string[] {
  const names: string[] = [];
  for (const node of ast.body) {
    if (node.type !== 'ExportNamedDeclaration') continue;
    const { source, specifiers } = node as BaseNode & {
      source?: { value?: unknown } | null;
      specifiers?: Array<{ exported?: { name?: string } }>;
    };
    if (reexportsOnly && typeof source?.value !== 'string') continue;
    for (const specifier of specifiers ?? []) {
      const exported = specifier.exported?.name;
      if (exported && exported !== 'default') names.push(exported);
    }
  }
  return names;
}

/**
 * Whether the module re-exports everything from another module of its own file, as the shim
 * `@sentry/tanstackstart-react` loads for the server entry does (`export * from "<entry>?sentry-tunnel-original"`).
 * That module is transformed as the entry too, and its classes are wrapped there.
 */
function reexportsAllFromSameFile(ast: ProgramBody, normalizedId: string): boolean {
  return starReexportSources(ast).some(source => normalizePath(source.replace(/[?#].*$/, '')) === normalizedId);
}

/** Sources of the `export * from "..."` statements of a module. */
function starReexportSources(ast: ProgramBody): string[] {
  const sources: string[] = [];
  for (const node of ast.body) {
    if (node.type !== 'ExportAllDeclaration') continue;
    const { exported, source } = node as BaseNode & { exported?: unknown; source?: { value?: unknown } };
    if (!exported && typeof source?.value === 'string') sources.push(source.value);
  }
  return sources;
}

function configuredClassWrappers(config: WorkerConfig): Map<string, ClassWrapperKind> {
  const classWrappers = new Map<string, ClassWrapperKind>();
  for (const { className } of config.durableObjects) {
    classWrappers.set(className, 'durableObject');
  }
  for (const { className } of config.workflows) {
    classWrappers.set(className, 'workflow');
  }
  for (const className of config.workerEntrypoints) {
    classWrappers.set(className, 'workerEntrypoint');
  }
  return classWrappers;
}

type PluginContext = PluginContextLike & {
  environment?: Parameters<ReturnType<typeof createIdResolver>>[0];
};

export function sentryCloudflareAutoInstrumentPlugin(options: { wranglerConfigPath?: string } = {}) {
  let workerConfig: WorkerConfig | undefined;
  let entryFilePath: string | undefined;
  // A `main` that is not a file path (a package export or virtual module).
  let entrySpecifier: string | undefined;
  let configPath: string | undefined;
  let resolveId: ReturnType<typeof createIdResolver> | undefined;
  // Each environment resolves with its own conditions, so the entry may differ between them.
  const resolvedEntries = new Map<string, Promise<string | undefined>>();
  // Per environment, the ID of a virtual module another plugin serves as `main`.
  const virtualEntries = new Map<string, string>();

  let instrumentFilePath: string | undefined;
  let isVinext = false;
  let isVoid = false;
  // The `worker.exports` file of a Void app, with the configured classes that the entry does not export itself.
  const voidWorkerExports = new Map<string, string[]>();

  function resolveEntrySpecifier(plugin: PluginContext | undefined, specifier: string): Promise<string | undefined> {
    const environment = plugin?.environment;
    if (!environment || !resolveId) return Promise.resolve(undefined);

    let entry = resolvedEntries.get(environment.name);
    if (!entry) {
      // Resolved from the config file, as wrangler does. Without an importer, Vite's resolver
      // tries the specifier as a path below the root first.
      entry = resolveId(environment, specifier, configPath)
        .catch(() => undefined)
        .then(id => (id ? normalizePath(id.replace(/[?#].*$/, '')) : undefined));
      resolvedEntries.set(environment.name, entry);
    }
    return entry;
  }

  async function instrumentFacadeEntrypoints({ ast, code, state, plugin }: RuleContext): Promise<void> {
    // Other plugins append these to the facade, such as vinext's Workers Cache response stages. `default` is
    // the user entry, which the entry transform wraps.
    const names = specifierExports(ast, true);
    if (names.length === 0) return;

    // A virtual module has no directory. Resolve options and `@sentry/nextjs/cloudflare` from a real file.
    const importer = entryFilePath ?? configPath;
    if (!importer) return;

    const sentryModule =
      isVinext && (await resolvesNextjsCloudflare(plugin, importer)) ? NEXTJS_CLOUDFLARE_MODULE : undefined;
    const { optionsFn, importStmt: optionsImport } = instrumentFilePath
      ? buildOptionsImport(importer, instrumentFilePath, { absolute: true })
      : { optionsFn: ENV_FALLBACK_OPTIONS_FN, importStmt: undefined };

    // Adapters build some entrypoints with a factory, which no static check can see. `withSentry`
    // checks at run time whether the value extends `WorkerEntrypoint`, and returns any other value,
    // such as a Durable Object, unchanged.
    const classWrappers = new Map<string, ClassWrapperKind>(names.map(name => [name, 'workerEntrypoint']));
    applyAutoInstrumentTransforms(
      code,
      ast,
      { classWrappers, optionsFn, optionsImport, sentryModule, wrapDefault: false },
      state,
    );
  }

  function instrumentVoidWorkerExports(ctx: RuleContext, config: WorkerConfig, expected: string[]): void {
    const { ast, code, id, state, plugin } = ctx;

    const classWrappers = configuredClassWrappers(config);
    // The file exists for the named entrypoints of the Worker, and a class can come from another module.
    // `withSentry` checks at run time whether the value extends `WorkerEntrypoint`, and returns any other
    // value unchanged.
    for (const name of specifierExports(ast, false)) {
      if (!classWrappers.has(name)) classWrappers.set(name, 'workerEntrypoint');
    }

    const { optionsFn, importStmt: optionsImport } = instrumentFilePath
      ? buildOptionsImport(normalizePath(id.replace(/[?#].*$/, '')), instrumentFilePath)
      : { optionsFn: ENV_FALLBACK_OPTIONS_FN, importStmt: undefined };

    const result = applyAutoInstrumentTransforms(
      code,
      ast,
      { classWrappers, optionsFn, optionsImport, wrapDefault: false },
      state,
    );

    const missing = expected.filter(name => !result?.wrappedClasses.has(name));
    if (missing.length > 0) {
      plugin?.warn?.(
        `[sentry] Could not auto-instrument ${missing.join(', ')}. ` +
          'Neither the worker entry nor the `worker.exports` file has an export matching them. ' +
          'Export them by name or wrap them manually with corresponding `instrument*WithSentry` helpers.',
      );
    }
  }

  async function instrumentEntry(ctx: RuleContext, config: WorkerConfig): Promise<void> {
    const { code, id, state } = ctx;
    const plugin = ctx.plugin as PluginContext | undefined;

    const virtualEntry = plugin?.environment && virtualEntries.get(plugin.environment.name);
    const entryPath =
      virtualEntry ?? (entrySpecifier ? await resolveEntrySpecifier(plugin, entrySpecifier) : entryFilePath);
    if (!entryPath) return;

    // Vite may append query/hash params to the module ID.
    const normalizedId = normalizePath(id.replace(/[?#].*$/, ''));

    if (normalizedId !== entryPath) {
      // Tolerate a differing JS-flavored extension (e.g. `.js` vs `.ts`).
      if (!JS_EXTENSION_REGEX.test(normalizedId) || !JS_EXTENSION_REGEX.test(entryPath)) return;
      if (normalizedId.replace(JS_EXTENSION_REGEX, '') !== entryPath.replace(JS_EXTENSION_REGEX, '')) return;
    }

    // Read only now, so that no other module is parsed.
    const ast = ctx.ast;

    const classWrappers = configuredClassWrappers(config);
    if (isVoid) {
      for (const className of voidWorkflowExports(ast)) {
        classWrappers.set(className, 'workflow');
      }
    }

    // An `agents` Agent is a Durable Object, so wrangler lists it among the DO bindings and only
    // its base-class chain tells the two apart. Detection walks the module graph (base classes
    // usually live in their own file), so it is limited to the configured DO classes. An Alchemy
    // app has no config that lists them, so there the class exports of the entry are checked.
    //
    // Only `resolve` is handed over — never `load`: awaiting `load()` from inside a transform
    // hook deadlocks the build, since the module can't finish loading while this transform is
    // still pending. `agentClass` reads sibling modules off disk instead.
    const resolver = { resolve: plugin?.resolve?.bind(plugin) };
    if (config.wrapUnlistedClasses) {
      for (const [name, kind] of await detectExportedClasses(ast, normalizedId, resolver)) {
        classWrappers.set(name, kind);
      }
    }
    const agentCandidates = collectAgentCandidates(ast, durableObjectNames(classWrappers));
    const agentClasses = await detectAgentClasses(ast, normalizedId, agentCandidates, resolver);

    // A vinext app with `@sentry/nextjs` installed gets `withSentry` of `@sentry/nextjs/cloudflare`.
    const sentryModule =
      isVinext && (await resolvesNextjsCloudflare(plugin, normalizedId)) ? NEXTJS_CLOUDFLARE_MODULE : undefined;

    const { optionsFn, importStmt: optionsImport } = instrumentFilePath
      ? // A virtual module has no directory to import from relatively.
        buildOptionsImport(entryPath, instrumentFilePath, { absolute: !!virtualEntry })
      : { optionsFn: ENV_FALLBACK_OPTIONS_FN, importStmt: undefined };

    // The TanStack Start server entry shim with a release wraps the default export of the entry it re-exports
    // (`export default addReleaseMetaTag(serverEntry, release)`). That entry is wrapped already, and a second
    // `withSentry` would start a second trace for each request.
    const reexportsEntry = reexportsAllFromSameFile(ast, normalizedId);

    // The entry of a Void app re-exports everything from the `worker.exports` file of the app, by its absolute
    // path. That module is transformed after this one, and its classes are wrapped there.
    const workerExports = isVoid ? starReexportSources(ast).filter(source => isAbsolute(source)) : [];

    // No registration import is injected here: the orchestrion plugin's
    // subscribe-injection makes each bundled package self-register its channel
    // subscriber on the global marker, so wrapping the entry with `withSentry`
    // is all this plugin needs to do.
    const result = applyAutoInstrumentTransforms(
      code,
      ast,
      {
        classWrappers,
        agentClasses,
        optionsFn,
        optionsImport,
        sameWorkerBindings: config.sameWorkerBindings,
        durableObjectExports: durableObjectNames(classWrappers),
        separatelyWrappedModules: workerExports,
        sentryModule,
        workerInfo: { name: config.name, compatibilityDate: config.compatibilityDate },
        wrapDefault: !reexportsEntry,
      },
      state,
    );

    const wrappedClasses = result?.wrappedClasses ?? new Set<string>();
    const missing = [...classWrappers.keys()].filter(name => !wrappedClasses.has(name));

    for (const source of workerExports) {
      voidWorkerExports.set(normalizePath(source), missing);
    }

    if (missing.length > 0 && !reexportsEntry && workerExports.length === 0) {
      plugin?.warn?.(
        `[sentry] Could not auto-instrument ${missing.join(', ')}. ` +
          'The worker entry has no export matching them. ' +
          'Star re-exports (`export * from "./do"`) are not matched. ' +
          'Export them by name or wrap them manually with corresponding `instrument*WithSentry` helpers.',
      );
    }
  }

  const rule: RewriteRule = {
    name: 'cloudflare-worker-entry',
    include: {
      // The worker entry never belongs to the client (browser) environment.
      // Skipping it keeps a same-basename sibling (e.g. a `src/index.tsx`
      // client entry next to a `src/index.ts` worker) out of the browser bundle.
      environment: name => name !== 'client',
    },
    apply: async ctx => {
      if (!workerConfig || (!entryFilePath && !entrySpecifier)) return;

      // Named entrypoints appended to this facade are invoked through `ctx.exports` and never run
      // the wrapped default export, so `Sentry.init` does not run in that invocation.
      if (isCloudflareWorkerEntry(ctx.id)) return instrumentFacadeEntrypoints(ctx);

      const expected = voidWorkerExports.get(normalizePath(ctx.id.replace(/[?#].*$/, '')));
      return expected ? instrumentVoidWorkerExports(ctx, workerConfig, expected) : instrumentEntry(ctx, workerConfig);
    },
  };

  return {
    ...(createTransformPlugin('vite', [rule]) as TransformPlugin),
    name: 'sentry-cloudflare-auto-instrument',
    // vinext appends its Workers Cache entrypoints to the worker-entry module in a normal transform.
    // Running after all normal plugins makes them visible here in any plugin order.
    enforce: 'post' as const,
    // Without it, `vite dev` calls `buildStart` only for the client environment, which this plugin skips.
    perEnvironmentStartEndDuringDev: true,

    async configResolved(config: {
      root: string;
      mode?: string;
      plugins?: readonly { name?: string; api?: unknown }[];
      logger?: { warn(msg: string): void };
    }): Promise<void> {
      isVinext = config.plugins?.some(plugin => plugin.name?.startsWith('vinext:')) ?? false;

      let result: ResolvedWorkerConfig | undefined;
      // `@cloudflare/vite-plugin` v2 reads only `cloudflare.config.ts`. An explicit wrangler config path wins.
      if (!options.wranglerConfigPath) {
        try {
          result = await resolveCloudflareConfig(config.root, config.mode);
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          config.logger?.warn(
            `[sentry] Could not load \`cloudflare.config.ts\`, auto-instrumentation disabled: ${reason}`,
          );
          return;
        }
      }

      result ??= await resolveWranglerConfig(config.root, options.wranglerConfigPath);

      // A native Void app. `void:routing` writes the Worker entry, and Void gives it to
      // `@cloudflare/vite-plugin` in code, so a config file is optional and its entry is not used.
      if (config.plugins?.some(plugin => plugin.name === 'void:routing')) {
        isVoid = true;
        // `voidPlugin()` writes the bindings of the app to this file when it is called, for example
        // the Durable Objects of `durable-objects/`.
        result ??= await resolveWranglerConfig(config.root, VOID_WRANGLER_CONFIG);
        workerConfig = result?.config ?? {
          durableObjects: [],
          workflows: [],
          workerEntrypoints: [],
          sameWorkerBindings: [],
        };
        entryFilePath = normalizePath(resolve(config.root, '.void/entry.ts'));
        // `.void` is a generated directory that is not in version control.
        instrumentFilePath = resolveInstrumentFile(config.root);
        return;
      }

      // A Void app that keeps the entry of an existing Worker (`cloudflare.main`) has no `void:routing`. The
      // config that `voidPlugin()` writes names that entry.
      result ??= await resolveWranglerConfig(config.root, VOID_WRANGLER_CONFIG);

      result ??= resolveAlchemyConfig(config.root, config.plugins);

      if (!result) {
        // An explicit path that fails is a misconfiguration worth naming;
        // without one, hint at the option so custom-named configs (e.g. a
        // `configPath` handed to @cloudflare/vite-plugin) are discoverable.
        config.logger?.warn(
          options.wranglerConfigPath
            ? `[sentry] Could not find or parse the wrangler config "${basename(options.wranglerConfigPath)}" ` +
                '(resolved against the Vite root) — auto-instrumentation disabled.'
            : '[sentry] Found no `cloudflare.config.ts` and no parseable wrangler config, auto-instrumentation ' +
                'disabled. Set `wranglerConfigPath` if your wrangler config uses a custom name.',
        );
        return;
      }

      workerConfig = result.config;
      const main = workerConfig.main;
      if (main && isAbsolute(main)) {
        // Normalize separators so the entry-module comparison holds on Windows.
        entryFilePath = normalizePath(main);
        // Without `main` in an Alchemy app, the entry can be a file of the framework in `node_modules`.
        instrumentFilePath =
          resolveInstrumentFile(dirname(main)) ??
          (result.configPath ? undefined : resolveInstrumentFile(result.configDir));
      } else if (main) {
        entrySpecifier = main;
        configPath = result.configPath;
        // Not `this.resolve()`: Rollup's commonjs resolver loads the module it resolves, so a
        // resolve of the entry from the entry's own `transform` never finishes.
        resolveId = createIdResolver(config as ResolvedConfig);
        // A package entry has no project directory of its own.
        instrumentFilePath = resolveInstrumentFile(result.configDir);
      }
    },

    async buildStart(this: PluginContext): Promise<void> {
      const environment = this.environment;
      if (!entrySpecifier || !environment || environment.name === 'client') return;

      if (await resolveEntrySpecifier(this, entrySpecifier)) return;

      // Vite's own resolver does not see virtual modules other plugins serve, such as Solid's
      // `virtual:solid-ssr-handler`. The plugin pipeline does, and here, unlike in `transform`, it can't wait
      // on the entry's own transform.
      const resolved = await this.resolve?.(entrySpecifier, configPath ?? '').catch(() => undefined);
      if (resolved) {
        virtualEntries.set(environment.name, normalizePath(resolved.id.replace(/[?#].*$/, '')));
        return;
      }

      this.warn?.(`[sentry] Could not resolve the Worker entry "${entrySpecifier}". Auto-instrumentation disabled.`);
    },
  };
}
