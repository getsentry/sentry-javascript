import { getCodeInjectionPosition } from '@sentry/bundler-plugins/loader-utils';
import type { LoaderThis } from './types';
import { stringifyForCodeInjection } from '@sentry/core';

export type ModuleMetadataInjectionLoaderOptions = {
  applicationKey: string;
};

/**
 * Inject `_sentryModuleMetadata` into every module so that the
 * `thirdPartyErrorFilterIntegration` can tell first-party code from
 * third-party code.
 *
 * This is the Turbopack equivalent of what `@sentry/bundler-plugins/webpack` does
 * via its `moduleMetadata` option.
 *
 * Options:
 *   - `applicationKey`: The application key used to tag first-party modules.
 */
export default function moduleMetadataInjectionLoader(
  this: LoaderThis<ModuleMetadataInjectionLoaderOptions>,
  userCode: string,
): string {
  const { applicationKey } = 'getOptions' in this ? this.getOptions() : this.query;

  // We do not want to cache injected values across builds
  this.cacheable(false);

  // The snippet mirrors what @sentry/bundler-plugins/webpack injects for moduleMetadata.
  // It is wrapped in a try-catch IIFE (matching the webpack plugin's CodeInjection pattern)
  // so that injection failures in node_modules or unusual environments never break the module.
  // The IIFE resolves the global object and stores metadata keyed by (new Error).stack
  // so the SDK can map chunk filenames to metadata at runtime.
  // Unlike CodeInjection, it keeps the full stack, because `tagTurbopackRuntime` finds the runtime file in it.
  // Not putting any newlines in the generated code will decrease the likelihood of sourcemaps breaking.
  const metadata = stringifyForCodeInjection({ [`_sentryBundlerPluginAppKey:${applicationKey}`]: true });
  const injectedCode =
    ';!function(){try{' +
    'var e="undefined"!=typeof globalThis?globalThis:"undefined"!=typeof window?window:"undefined"!=typeof global?global:"undefined"!=typeof self?self:{};' +
    'e._sentryModuleMetadata=e._sentryModuleMetadata||{},' +
    `e._sentryModuleMetadata[(new e.Error).stack]=Object.assign({},e._sentryModuleMetadata[(new e.Error).stack],${metadata});` +
    '}catch(e){}}();';

  const injectionIndex = getCodeInjectionPosition(userCode);
  const codeToInject = injectionIndex === userCode.length ? `\n${injectedCode}` : injectedCode;
  return `${userCode.slice(0, injectionIndex)}${codeToInject}${userCode.slice(injectionIndex)}`;
}
