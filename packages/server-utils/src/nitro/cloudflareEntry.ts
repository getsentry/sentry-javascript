import { stringifyForCodeInjection } from '@sentry/core';
import type { RollupPlugin } from '../orchestrion/bundler/rollup';

const WRAPPED_ENTRY_ID = '\0sentry-cloudflare-entry';
const ORIGINAL_ENTRY_QUERY = '?sentry-cloudflare-original';
// The Durable Object class that the Cloudflare presets of Nitro export from the Worker entry.
const NITRO_DURABLE_OBJECT = '$DurableObject';

function normalizePath(path: string): string {
  return path.replace(/\\/g, '/');
}

interface WrapNitroCloudflareEntryOptions {
  /** The Worker entry of Nitro, `nitro.options.entry`. */
  entry: string;
  /** A module whose default export returns the options for `withSentry` from the `env` of the Worker. */
  optionsFile: string;
  /**
   * A module that exports `wrapNitroCloudflareEntryWithSentry` and `wrapNitroDurableObjectWithSentry`, such as
   * `@sentry/cloudflare/nitro-entry`.
   */
  wrapperModule: string;
  /** Passed as the third argument to `wrapNitroCloudflareEntryWithSentry` of a framework SDK's `wrapperModule`. */
  entryWrapperArgument?: string;
}

/**
 * A Rollup plugin that replaces the Nitro Worker entry with a module that exports its default export and its
 * `$DurableObject` export wrapped by `wrapperModule`, with the options that `optionsFile` returns, and all its other
 * exports unchanged.
 */
export function wrapNitroCloudflareEntryPlugin({
  entry,
  optionsFile,
  wrapperModule,
  entryWrapperArgument,
}: WrapNitroCloudflareEntryOptions): { name: string } {
  let hasDurableObject = false;
  let hasDefaultExport = true;

  function getWrappedEntryCode(originalEntry: string): string {
    const lines = [
      `import { wrapNitroCloudflareEntryWithSentry } from ${stringifyForCodeInjection(wrapperModule)};`,
      `import userOptions from ${stringifyForCodeInjection(optionsFile)};`,
      `import handler from ${stringifyForCodeInjection(originalEntry)};`,
      `export * from ${stringifyForCodeInjection(originalEntry)};`,
      `export default wrapNitroCloudflareEntryWithSentry(userOptions, handler, ${entryWrapperArgument ? stringifyForCodeInjection(entryWrapperArgument) : 'undefined'});`,
    ];

    // The local export takes precedence over the same name of `export *`.
    if (hasDurableObject) {
      lines.push(
        `import { wrapNitroDurableObjectWithSentry } from ${stringifyForCodeInjection(wrapperModule)};`,
        `import { ${NITRO_DURABLE_OBJECT} as NitroDurableObject } from ${stringifyForCodeInjection(originalEntry)};`,
        `export const ${NITRO_DURABLE_OBJECT} = wrapNitroDurableObjectWithSentry(userOptions, NitroDurableObject);`,
      );
    }

    return lines.join('\n');
  }

  const plugin: RollupPlugin = {
    name: 'sentry-nitro-cloudflare-entry',
    async resolveId(source, importer, options) {
      // Nitro passes its entry, a path without a file extension, as the Rollup input.
      if (!options.isEntry || normalizePath(source) !== normalizePath(entry)) {
        return null;
      }

      const resolution = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (!resolution || resolution.external) {
        return null;
      }

      // The `cloudflare` (service worker) preset registers a `fetch` listener and has no default export.
      const moduleInfo = await this.load(resolution);
      if (!moduleInfo.exports?.includes('default')) {
        hasDefaultExport = false;
        this.warn(`[Sentry] The Nitro entry has no default export, so Sentry cannot wrap it with \`withSentry\`.`);
        return null;
      }

      hasDurableObject = moduleInfo.exports.includes(NITRO_DURABLE_OBJECT);
      return WRAPPED_ENTRY_ID;
    },
    load(id) {
      return id === WRAPPED_ENTRY_ID ? getWrappedEntryCode(entry) : null;
    },
    // The Vite builder of Nitro 3 resolves the entry before it asks this plugin, so `resolveId` cannot replace the
    // entry there. Then this hook replaces the code of the entry module. The new code imports the original code from
    // the same file with a query, which Vite loads as a second module.
    transform(code, id) {
      if (
        !hasDefaultExport ||
        !this.getModuleInfo(id)?.isEntry ||
        normalizePath(id).replace(JS_EXTENSION_REGEX, '') !== normalizePath(entry).replace(JS_EXTENSION_REGEX, '')
      ) {
        return null;
      }

      const exportedNames = getExportedNames(this.parse(code).body as ExportNode[]);
      if (!exportedNames.has('default')) {
        this.warn(`[Sentry] The Nitro entry has no default export, so Sentry cannot wrap it with \`withSentry\`.`);
        return null;
      }

      hasDurableObject = exportedNames.has(NITRO_DURABLE_OBJECT);
      return { code: getWrappedEntryCode(`${id}${ORIGINAL_ENTRY_QUERY}`), map: { mappings: '' } };
    },
  };

  // The declared type leaves `rollup` out of the types of `@sentry/node/nitro`, whose users may not have it.
  return plugin;
}

const JS_EXTENSION_REGEX = /\.[cm]?[jt]s$/;

type ExportNode = {
  type: string;
  declaration?: { id?: { name?: string }; declarations?: { id?: { name?: string } }[] } | null;
  specifiers?: { exported?: { name?: string; value?: unknown } }[];
};

function getExportedNames(programBody: ExportNode[]): Set<unknown> {
  const names = new Set<unknown>();

  for (const node of programBody) {
    if (node.type === 'ExportDefaultDeclaration') {
      names.add('default');
    } else if (node.type === 'ExportNamedDeclaration') {
      names.add(node.declaration?.id?.name);
      node.declaration?.declarations?.forEach(declaration => names.add(declaration.id?.name));
      node.specifiers?.forEach(specifier => names.add(specifier.exported?.name ?? specifier.exported?.value));
    }
  }

  return names;
}
