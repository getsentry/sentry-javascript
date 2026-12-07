import { dirname } from 'node:path';
import {
  type CallSiteRewriter,
  createCallSiteRewriter,
  type PluginContextLike,
  type RewriteOutput,
  type RewriterOptions,
  type RewriteRule,
} from './rewriter';

type LoaderCallback = (error: Error | null, content?: string, sourceMap?: unknown) => void;

/** The part of a webpack or Turbopack loader context that the loader uses. */
export interface LoaderContextLike<Options> {
  resourcePath: string;
  /** webpack 5 and Turbopack. */
  getOptions?(): Options;
  /** webpack 4. */
  query?: Options | string;
  async(): LoaderCallback | undefined;
  callback: LoaderCallback;
  /** Resolves `request` from the directory `context` with the bundler's resolver. */
  resolve?(context: string, request: string, callback: (error: Error | null, result?: string | false) => void): void;
}

export type TransformLoader<Options> = (this: LoaderContextLike<Options>, source: string, inputMap?: unknown) => void;

/**
 * A webpack or Turbopack loader that runs a rewriter on every module it
 * gets. A module that the rewriter cannot handle passes through unchanged.
 *
 * @param rewriterFor called for every module. Turbopack makes a loader
 * context per module, so the caller keeps the rewriter between calls.
 */
export function createTransformLoader<Options>(
  rewriterFor: (options: Options) => CallSiteRewriter | undefined,
): TransformLoader<Options> {
  return function (source, inputMap) {
    const callback = this.async() ?? this.callback;
    const passThrough = (): void => callback(null, source, inputMap);
    const finish = (output: RewriteOutput | null | undefined): void =>
      output ? callback(null, output.code, output.map ?? inputMap) : passThrough();

    let output: ReturnType<CallSiteRewriter['transform']> | undefined;
    try {
      const options = (this.getOptions ? this.getOptions() : this.query) as Options;
      output = rewriterFor(options)?.transform(source, this.resourcePath, pluginContextOf(this));
    } catch {
      return passThrough();
    }

    if (output instanceof Promise) {
      output.then(finish, passThrough);
    } else {
      finish(output);
    }
  };
}

/** Gives rules the bundler's resolver, when the loader context has one. */
function pluginContextOf(loader: LoaderContextLike<unknown>): PluginContextLike | undefined {
  if (typeof loader.resolve !== 'function') return undefined;
  return {
    resolve: (source, importer = loader.resourcePath) =>
      new Promise(done => {
        loader.resolve?.(dirname(importer), source, (error, result) => done(!error && result ? { id: result } : null));
      }),
  };
}

/** The options that {@link createTransformLoaderRule} gives to the loader. */
export interface TransformLoaderOptions {
  rewriter?: CallSiteRewriter;
}

export interface TransformLoaderRule {
  test?: RegExp[];
  enforce: 'pre';
  use: [{ loader: string; options: TransformLoaderOptions }];
}

/**
 * A webpack module rule that runs the rules on every module, in one pass.
 * Returns `undefined` without rules.
 *
 * @param loader path of a module whose default export is
 * `createTransformLoader<TransformLoaderOptions>(options => options.rewriter)`
 */
export function createTransformLoaderRule(
  loader: string,
  rules: RewriteRule[],
  options?: RewriterOptions,
): TransformLoaderRule | undefined {
  if (rules.length === 0) return undefined;

  // SWC runs after the loader and takes names only from the map it gets.
  const rewriter = createCallSiteRewriter(rules, { mapNames: true, ...options });

  // With a test, webpack does not run the loader for other modules.
  const ids = rules.map(rule => rule.include.id).filter(id => id !== undefined);
  const test = ids.length === rules.length ? ids : undefined;

  // The rewriter goes to the loader by reference, as webpack keeps the
  // options object of a rule that a plugin adds.
  return { ...(test && { test }), enforce: 'pre', use: [{ loader, options: { rewriter } }] };
}
