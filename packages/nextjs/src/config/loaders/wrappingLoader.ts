import {
  type CallSiteRewriter,
  createCallSiteRewriter,
  createTransformLoader,
  parseModule,
} from '@sentry/bundler-plugins/rewriter';
import type { LoaderThis } from './types';
import { type WrappingLoaderOptions, wrappingRule } from './wrappingRule';

export type { WrappingLoaderOptions };

// NOTE: This file must not import anything from outside `src/config/loaders`. The loaders are their
// own rollup entry point built with `preserveModules`, so emitted paths are relative to the module
// graph's common root - an outside import moves that root up and nests every loader one directory
// deeper, breaking the `path.resolve(__dirname, 'loaders', ...)` lookups in `webpack.ts`. That is why
// `silent` is checked inline here rather than via the shared `getBuildLogger` helper.

let showedMissingAsyncStorageModuleWarning = false;

const SILENT_LOGGER = { warn: (): void => undefined };

// webpack gives every module of a rule the same options object.
const rewriters = new WeakMap<WrappingLoaderOptions, CallSiteRewriter>();

const transformLoader = createTransformLoader<WrappingLoaderOptions>(options => {
  let rewriter = rewriters.get(options);
  if (!rewriter) {
    rewriter = createCallSiteRewriter([wrappingRule(options)], {
      // The loader runs after the compiler, so a `.tsx` file holds JavaScript.
      parse: (code, id) => parseModule(code, id, 'js'),
      ...(options.silent && { logger: SILENT_LOGGER }),
    });
    rewriters.set(options, rewriter);
  }
  return rewriter;
});

/**
 * Wraps the exports of a page, API route, middleware, server component or
 * route handler file with the wrapper functions of the SDK. The file stays
 * the module that it was: its data-fetching functions, handlers and
 * components are wrapped in place, and all other exports stay as written.
 */
export default function wrappingLoader(
  this: LoaderThis<WrappingLoaderOptions>,
  userCode: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  userModuleSourceMap: any,
): void {
  const { wrappingTargetKind, nextjsRequestAsyncStorageModulePath, silent } =
    'getOptions' in this ? this.getOptions() : this.query;

  const usesAsyncStorage = wrappingTargetKind === 'server-component' || wrappingTargetKind === 'route-handler';
  if (
    usesAsyncStorage &&
    nextjsRequestAsyncStorageModulePath === undefined &&
    !showedMissingAsyncStorageModuleWarning &&
    !silent
  ) {
    // oxlint-disable-next-line sdk/no-unsandboxed-console -- build-time output
    console.warn(
      "[@sentry/nextjs] The Sentry SDK could not access the 'RequestAsyncStorage' module. Certain features may not work. There is nothing you can do to fix this yourself, but future SDK updates may resolve this.",
    );
    showedMissingAsyncStorageModuleWarning = true;
  }

  transformLoader.call(this, userCode, userModuleSourceMap);
}
