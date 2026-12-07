import {
  addImport,
  collectDeclaringStatements,
  collectExportNames,
  collectManuallyWrappedLocals,
  createTransformPlugin,
  exportedName,
  findNamedExports,
  isCallToMethod,
  isCommonJsModule,
  type ProgramBody,
  type RewriteRule,
  type RuleContext,
  walk,
  type WrapExpression,
  wrapExports,
  wrapForeignExport,
  wrapInlineExport,
  wrapLocalBinding,
  wrapSpecifierExports,
} from '@sentry/bundler-plugins/rewriter';
import type { Plugin } from 'vite';
import type { ResolvedKitConfig } from './kitConfig';
import { isNativeServerTracingEnabled } from './kitConfig';
import { getHooksFileName, makeEntryFileMatcher } from './svelteConfig';

export type AutoInstrumentSelection = {
  /**
   * If this flag is `true`, the Sentry plugins will automatically instrument the `load` function of
   * your universal `load` functions declared in your `+page.(js|ts)` and `+layout.(js|ts)` files.
   *
   * @default true
   */
  load?: boolean;

  /**
   * If this flag is `true`, the Sentry plugins will automatically instrument the `load` function of
   * your server-only `load` functions declared in your `+page.server.(js|ts)`
   * and `+layout.server.(js|ts)` files.
   *
   * @default true
   */
  serverLoad?: boolean;

  /**
   * If this flag is `true`, the Sentry plugins will automatically instrument the request handlers
   * (`GET`, `POST`, `fallback`, ...) exported from your `+server.(js|ts)` files.
   *
   * @default true
   */
  serverRoute?: boolean;

  /**
   * If this flag is `true`, the Sentry plugins will automatically add `sentryHandle()` as the first
   * handler of `handle`, and wrap `handleError` with `handleErrorWithSentry`, in your server hooks
   * file. A hook that is missing is added.
   *
   * @default true
   */
  serverHooks?: boolean;

  /**
   * If this flag is `true`, the Sentry plugins will automatically wrap `handleError` with
   * `handleErrorWithSentry` in your client hooks file. A hook that is missing is added.
   *
   * @default true
   */
  clientHooks?: boolean;
};

/** The value of each `autoInstrument` key that the user does not set. */
export const AUTO_INSTRUMENT_DEFAULTS: Required<AutoInstrumentSelection> = {
  load: true,
  serverLoad: true,
  serverRoute: true,
  serverHooks: true,
  clientHooks: true,
};

type AutoInstrumentPluginOptions = AutoInstrumentSelection & {
  debug: boolean;
  getKitConfig: () => Promise<ResolvedKitConfig>;
};

type LoadWrapper = 'wrapLoadWithSentry' | 'wrapServerLoadWithSentry';

const LOAD_WRAPPERS: readonly LoadWrapper[] = ['wrapLoadWithSentry', 'wrapServerLoadWithSentry'];

const UNIVERSAL_LOAD_FILE = /(?:^|[\\/])\+(page|layout)\.(js|ts|mjs|mts)$/;
const SERVER_LOAD_FILE = /(?:^|[\\/])\+(page|layout)\.server\.(js|ts|mjs|mts)$/;
const SERVER_ROUTE_FILE = /(?:^|[\\/])\+server\.(js|ts|mjs|mts)$/;

const SDK = '__SENTRY_SVELTEKIT__';
const SDK_IMPORT = `import * as ${SDK} from '@sentry/sveltekit';`;
const SEQUENCE = '__SENTRY_SEQUENCE__';
const SEQUENCE_IMPORT = `import { sequence as ${SEQUENCE} } from '@sveltejs/kit/hooks';`;

const SERVER_ROUTE_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD', 'fallback'];

// The wrapper runs while the module loads, so a handler may still be unset.
const wrapServerRoute: WrapExpression = target =>
  `typeof ${target} === 'function' ? ${SDK}.wrapServerRouteWithSentry(${target}) : ${target}`;

type Hook = 'handle' | 'handleError';

interface HookWrapper {
  /** Wraps the hook the module exports. */
  wrap: WrapExpression;
  /** The hook to export when the module exports none. */
  standalone: string;
  /** The SDK calls that show the user set up the hook by hand. */
  handWrappers: readonly string[];
}

const HOOK_WRAPPERS: Record<Hook, HookWrapper> = {
  handle: {
    // Kit calls a missing `handle` as if it only resolves the request.
    wrap: target => `${target} == null ? ${SDK}.sentryHandle() : ${SEQUENCE}(${SDK}.sentryHandle(), ${target})`,
    standalone: `${SDK}.sentryHandle()`,
    handWrappers: ['sentryHandle'],
  },
  handleError: {
    // `handleErrorWithSentry` falls back to Kit's default handler.
    wrap: target => `${SDK}.handleErrorWithSentry(${target})`,
    standalone: `${SDK}.handleErrorWithSentry()`,
    handWrappers: ['handleErrorWithSentry'],
  },
};

// `sentryHandle` must run after this handle, which starts the SDK.
const CLOUDFLARE_INIT_HANDLE = 'initCloudflareSentryHandle';
const CLOUDFLARE_HANDLE_HINT = 'Add `sentryHandle()` to `handle`, after `initCloudflareSentryHandle()`.';

const isNotClientEnvironment = (name: string | undefined): boolean => name !== 'client';

type HooksFileMatchers = Record<'server' | 'client', (id: string) => boolean>;

/**
 * Creates a Vite plugin that automatically instruments the parts of the app
 * specified in @param options. This includes
 *
 * - universal `load` functions from `+page.(js|ts)` and `+layout.(js|ts)` files
 * - server-only `load` functions from `+page.server.(js|ts)` and `+layout.server.(js|ts)` files
 * - request handlers from `+server.(js|ts)` files
 * - `handle` and `handleError` in the server hooks file
 * - `handleError` in the client hooks file
 *
 * @returns the plugin, or `undefined` when nothing is to be instrumented
 */
export function makeAutoInstrumentationPlugin(options: AutoInstrumentPluginOptions): Plugin | undefined {
  const {
    load: wrapLoadEnabled,
    serverLoad: wrapServerLoadEnabled,
    serverRoute: wrapServerRouteEnabled,
    serverHooks: wrapServerHooksEnabled,
    clientHooks: wrapClientHooksEnabled,
    debug,
    getKitConfig,
  } = options;

  let isServerBuild: boolean | undefined = undefined;

  // On Vite 6+ `config.build.ssr` captured in `configResolved` no longer reliably reflects the per-environment build.
  // Prefer the environment of the current build and fall back to `isServerBuild` for older Vite versions that don't
  // expose environments.
  const isServerEnvironment = (name: string | undefined): boolean => (name != null ? name === 'ssr' : !!isServerBuild);

  // Whether we should skip server-side load instrumentation because SvelteKit's native server
  // tracing is enabled. If it is, adding our own wrapper on top would emit duplicate spans.
  let onlyInstrumentClientPromise: Promise<boolean> | undefined;
  const shouldOnlyInstrumentClient = (): Promise<boolean> =>
    (onlyInstrumentClientPromise ??= getKitConfig().then(isNativeServerTracingEnabled));

  // Set once the Kit config is read, so that the hooks rules check other
  // modules without waiting.
  let hooksFiles: HooksFileMatchers | undefined;
  let hooksFilesPromise: Promise<HooksFileMatchers> | undefined;
  const getHooksFiles = (): Promise<HooksFileMatchers> =>
    (hooksFilesPromise ??= getKitConfig().then(kitConfig => {
      hooksFiles = {
        server: makeEntryFileMatcher(kitConfig, [getHooksFileName(kitConfig, 'server')]),
        client: makeEntryFileMatcher(kitConfig, [getHooksFileName(kitConfig, 'client')]),
      };
      return hooksFiles;
    }));

  const hooksRule = (kind: 'server' | 'client', hooks: readonly Hook[]): RewriteRule => ({
    name: `sentry-sveltekit-${kind}-hooks`,
    // Kit can take the hooks file from any path, so Vite gets no id filter.
    include: kind === 'server' ? { environment: isNotClientEnvironment } : {},
    apply: ctx => {
      const apply = (matchers: HooksFileMatchers): void => {
        if (!matchers[kind](ctx.id)) return;
        const wrapped = wrapHooks(ctx, hooks);
        debug && wrapped.length && console.log(`Wrapping ${wrapped.join(' and ')} in ${ctx.id} with Sentry`);
      };
      return hooksFiles ? apply(hooksFiles) : getHooksFiles().then(apply);
    },
  });

  const plugin = createTransformPlugin(
    'vite',
    [
      ...(wrapLoadEnabled
        ? [
            loadRule(UNIVERSAL_LOAD_FILE, 'wrapLoadWithSentry', debug, async environment => {
              return !isServerEnvironment(environment) || !(await shouldOnlyInstrumentClient());
            }),
          ]
        : []),
      ...(wrapServerLoadEnabled
        ? [
            loadRule(SERVER_LOAD_FILE, 'wrapServerLoadWithSentry', debug, async () => {
              return !(await shouldOnlyInstrumentClient());
            }),
          ]
        : []),
      ...(wrapServerRouteEnabled ? [serverRouteRule(debug)] : []),
      ...(wrapServerHooksEnabled ? [hooksRule('server', ['handle', 'handleError'])] : []),
      ...(wrapClientHooksEnabled ? [hooksRule('client', ['handleError'])] : []),
    ],
    {
      logger: {
        warn: message =>
          console.warn(
            message.includes('Could not auto-instrument') ? `${message} ${CLOUDFLARE_HANDLE_HINT}` : message,
          ),
      },
    },
  );

  return (
    plugin && {
      // `enforce: 'pre'`, because the plugin needs to run before the SvelteKit plugin virtualizes all paths and ids.
      ...(plugin as Plugin),
      name: 'sentry-auto-instrumentation',

      configResolved: async config => {
        // The SvelteKit plugins trigger additional builds within the main (SSR) build.
        // We just need a mechanism to upload source maps only once.
        // `config.build.ssr` is `true` for that first build and `false` in the other ones.
        // Hence we can use it as a switch to upload source maps only once in main build.
        isServerBuild = !!config.build.ssr;

        if (wrapServerHooksEnabled || wrapClientHooksEnabled) {
          await getHooksFiles();
        }
      },
    }
  );
}

function serverRouteRule(debug: boolean): RewriteRule {
  return {
    name: 'wrapServerRouteWithSentry',
    include: {
      id: SERVER_ROUTE_FILE,
      environment: isNotClientEnvironment,
      code: /\b(?:GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD|fallback)\b/,
    },
    apply: ctx => {
      const { ast, state } = ctx;
      if (isCommonJsModule(ast)) return;

      // A name that only `export *` gives stays as it is. Kit lists every
      // exported method in the `Allow` header, so the module must not
      // export a method it does not have.
      const exportNames = collectExportNames(ast);
      const wrappers = new Map(
        SERVER_ROUTE_METHODS.filter(method => exportNames.has(method)).map(method => [method, wrapServerRoute]),
      );
      const wrapped = wrapExports(ctx, wrappers, { handWrappers: ['wrapServerRouteWithSentry'] });
      if (wrapped.size === 0) return;

      addImport(state, ast, SDK_IMPORT);
      state.report.wrapped.push(...wrapped);
      debug && console.log(`Wrapping ${[...wrapped].join(', ')} in ${ctx.id} with Sentry`);
    },
  };
}

/**
 * Wraps the hooks of a hooks file, and adds those it does not export. A
 * hook stays as it is when the module calls one of its SDK functions.
 *
 * @returns the names of the hooks it wrapped or added
 */
function wrapHooks(ctx: RuleContext, hooks: readonly Hook[]): string[] {
  const { ast, state } = ctx;
  if (isCommonJsModule(ast)) return [];

  const called = collectCalledNames(ast, [
    ...hooks.flatMap(hook => HOOK_WRAPPERS[hook].handWrappers),
    CLOUDFLARE_INIT_HANDLE,
  ]);
  const wrappers = new Map<Hook, WrapExpression>();
  for (const hook of hooks) {
    if (HOOK_WRAPPERS[hook].handWrappers.some(name => called.has(name))) {
      state.report.alreadyWrapped.push(hook);
    } else if (hook === 'handle' && called.has(CLOUDFLARE_INIT_HANDLE)) {
      // `sentryHandle` cannot go first here, and the rule does not
      // reorder the handles of the user.
      state.report.skipped.push(hook);
    } else {
      wrappers.set(hook, HOOK_WRAPPERS[hook].wrap);
    }
  }
  if (wrappers.size === 0) return [];

  const exportNames = collectExportNames(ast);
  const wrapped = wrapExports(ctx, wrappers);
  const usesSequence = wrapped.has('handle');
  for (const hook of wrappers.keys()) {
    if (wrapped.has(hook) || exportNames.has(hook)) continue;
    // A private name, as the module may have a binding named like the hook.
    const local = `__SENTRY_${hook}__`;
    state.append(`\nconst ${local} = ${HOOK_WRAPPERS[hook].standalone};\nexport { ${local} as ${hook} };\n`);
    wrapped.add(hook);
  }

  addImport(state, ast, SDK_IMPORT);
  if (usesSequence) addImport(state, ast, SEQUENCE_IMPORT);
  state.report.wrapped.push(...wrapped);
  return [...wrapped];
}

/** The names among `names` that the module calls, bare or as a member, anywhere. */
function collectCalledNames(ast: ProgramBody, names: readonly string[]): Set<string> {
  const called = new Set<string>();
  walk(ast.body, node => {
    for (const name of names) {
      if (isCallToMethod(node, name)) called.add(name);
    }
  });
  return called;
}

function loadRule(
  id: RegExp,
  wrapper: LoadWrapper,
  debug: boolean,
  isEnabled: (environment: string | undefined) => Promise<boolean>,
): RewriteRule {
  return {
    name: wrapper,
    include: { id, contains: ['load'] },
    apply: async ctx => {
      // Before the first read of `ctx.ast`, so that a module the rule leaves alone is not parsed.
      if (!(await isEnabled(ctx.plugin?.environment?.name))) return;

      if (wrapLoadExport(ctx, wrapper)) {
        debug && console.log(`Wrapping ${ctx.id} with Sentry load wrapper`);
      }
    },
  };
}

/**
 * Wraps the module's `load` export in place, in any export form, unless the
 * user already wrapped it.
 *
 * @returns whether the export was wrapped
 */
function wrapLoadExport({ ast, state }: RuleContext, wrapper: LoadWrapper): boolean {
  const handWrapped = collectManuallyWrappedLocals(ast, LOAD_WRAPPERS);
  const declaringStatements = collectDeclaringStatements(ast);
  // The wrapper runs while the module loads, so `load` may still be unset.
  const wrap = (target: string): string => `typeof ${target} === 'function' ? ${wrapper}(${target}) : ${target}`;
  let wrapped = false;

  for (const node of findNamedExports(ast, 'load')) {
    if (node.declaration) {
      if (handWrapped.has('load')) {
        state.report.alreadyWrapped.push('load');
      } else if (wrapInlineExport(state, node, 'load', wrap)) {
        wrapped = true;
      }
      continue;
    }

    wrapSpecifierExports(state, node, (specifier, sourceLiteral, prelude) => {
      const local = specifier.local?.type === 'Identifier' ? specifier.local.name : undefined;
      if (exportedName(specifier.exported) !== 'load' || !local) return undefined;

      if (sourceLiteral) {
        wrapped = true;
        return wrapForeignExport(state, local, 'load', sourceLiteral, prelude, wrap);
      }

      const declaringStatement = declaringStatements.get(local);
      if (handWrapped.has(local)) {
        state.report.alreadyWrapped.push('load');
        return undefined;
      }
      if (!declaringStatement) return undefined;

      wrapped = true;
      return `${wrapLocalBinding(state, local, declaringStatement, wrap)} as load`;
    });
  }

  if (wrapped) {
    state.report.wrapped.push('load');
    // The module may already bind the wrapper, e.g. through a re-export.
    if (!declaringStatements.has(wrapper)) {
      addImport(state, ast, `import { ${wrapper} } from '@sentry/sveltekit';`);
    }
  }
  return wrapped;
}
