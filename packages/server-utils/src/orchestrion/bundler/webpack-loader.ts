// The webpack/Turbopack code-transform loader. The module-injected custom
// transform is baked into the loader module itself: Turbopack (and worker-based
// loaders like `thread-loader`) serialize loader options as JSON, so
// function-valued options can never reach a loader — everything that crosses
// that boundary must stay serializable.
// Compiled into this package's build (the `@apm-js-collab` packages are bundled
// devDependencies and not resolvable on user installs); bundlers reference it
// by on-disk path via `getOrchestrionLoaderPath()`, so it needs its own
// entrypoint/subpath rather than being reachable from another module.
//
// Not built on upstream's `webpack-loader-factory`: it takes a `.js` file for an
// ES module when its text contains `import ` or `export `, even in a comment, and
// injecting an `import` into a CommonJS file breaks it.
import {
  createCodeTransformer,
  deserializeInstrumentations,
} from '@apm-js-collab/code-transformer-bundler-plugins/core';
import { dirname, relative } from 'node:path';
import type { AnyInstrumentationConfig, CustomTransform } from '../apmTypes';
import { moduleInjectedTransforms } from './moduleInjectedTransform';

interface LoaderOptions {
  instrumentations?: AnyInstrumentationConfig[];
  dcModule?: string;
  /** Only arrives when the bundler passes loader options by reference, so not with Turbopack. */
  customTransforms?: Record<string, CustomTransform>;
  /** Fixed import specifier for the module-injected snippet. */
  importSpecifier?: string;
  /**
   * Absolute path to the `@sentry/server-utils` module the snippet imports from.
   * When set, the snippet imports a PER-FILE RELATIVE path to it: Turbopack
   * rejects absolute-path imports ("server relative imports are not implemented
   * yet"), and a bare specifier emitted inside a transformed package doesn't
   * resolve from that package's location under isolated installs (pnpm). A
   * relative specifier is resolved from the importing file and consumed entirely
   * at build time. Takes precedence over `importSpecifier`.
   */
  importHelperPath?: string;
}

// The slice of the loader context we use.
interface LoaderContext {
  resourcePath: string;
  getOptions: () => LoaderOptions;
  async: () => (error: Error | null, code: string, sourceMap?: unknown) => void;
}

type LoaderFn = (this: LoaderContext, code: string, inputSourceMap?: string | object | null) => void;

function relativeImportSpecifier(fromFile: string, toFile: string): string {
  const rel = relative(dirname(fromFile), toFile).replace(/\\/g, '/');
  return rel.startsWith('.') ? rel : `./${rel}`;
}

const codeTransformerLoader: LoaderFn = function (code, inputSourceMap) {
  const callback = this.async();
  const options = this.getOptions();
  const importSpecifier = options.importHelperPath
    ? relativeImportSpecifier(this.resourcePath, options.importHelperPath)
    : options.importSpecifier;

  // Building this per file is cheap: it only deserializes the configs, and compares versions on a match.
  const transformer = createCodeTransformer({
    instrumentations: deserializeInstrumentations(options.instrumentations ?? []),
    dcModule: options.dcModule,
    customTransforms: { ...moduleInjectedTransforms(() => importSpecifier), ...options.customTransforms },
  });

  const result = transformer.transform(code, this.resourcePath, inputSourceMap);
  if (result) {
    callback(null, result.code, result.map);
  } else {
    callback(null, code, inputSourceMap);
  }
};

export default codeTransformerLoader;
