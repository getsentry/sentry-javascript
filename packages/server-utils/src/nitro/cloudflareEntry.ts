import { readFile } from 'node:fs/promises';
import { stringifyForCodeInjection } from '@sentry/core';
import type { RollupPlugin } from '../orchestrion/bundler/rollup';

const WRAPPED_ENTRY_ID = '\0sentry-cloudflare-entry';
// The Durable Object class that the Cloudflare presets of Nitro export from the Worker entry.
const NITRO_DURABLE_OBJECT = '$DurableObject';

function normalizePath(path: string): string {
  return path.replace(/\\/g, '/');
}

interface WrapNitroCloudflareEntryOptions {
  /** The Worker entry of Nitro, `nitro.options.entry`. A function, when Nitro can still replace it during the build. */
  entry: string | (() => string | undefined);
  /** The entry before Nitro replaced it. The replacement re-exports it with `export *`, so its names are read there. */
  originalEntry?: () => string | undefined;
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
  entry: entryOption,
  originalEntry,
  optionsFile,
  wrapperModule,
  entryWrapperArgument,
}: WrapNitroCloudflareEntryOptions): { name: string } {
  let hasDurableObject = false;

  function getEntry(): string | undefined {
    return typeof entryOption === 'function' ? entryOption() : entryOption;
  }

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
    resolveId: {
      // Vite's own plugins resolve the entry before a plugin without an order.
      order: 'pre',
      async handler(source, importer, options) {
        const entry = getEntry();
        // Nitro passes its entry, a path without a file extension, as the Rollup input.
        if (!options.isEntry || !entry || normalizePath(source) !== normalizePath(entry)) {
          return null;
        }

        const resolution = await this.resolve(source, importer, { ...options, skipSelf: true });
        if (!resolution || resolution.external) {
          return null;
        }

        const exportsEntry = originalEntry?.() ?? entry;
        const exportsResolution =
          exportsEntry === entry ? resolution : await this.resolve(exportsEntry, undefined, { skipSelf: true });
        const exportedNames = exportsResolution && (await readExportedNames(this, exportsResolution.id));

        // The `cloudflare` (service worker) preset registers a `fetch` listener and has no default export.
        if (exportedNames && !exportedNames.has('default')) {
          this.warn(`[Sentry] The Nitro entry has no default export, so Sentry cannot wrap it with \`withSentry\`.`);
          return null;
        }

        hasDurableObject = !!exportedNames?.has(NITRO_DURABLE_OBJECT);
        return WRAPPED_ENTRY_ID;
      },
    },
    load(id) {
      const entry = getEntry();
      return id === WRAPPED_ENTRY_ID && entry ? getWrappedEntryCode(entry) : null;
    },
  };

  // The declared type leaves `rollup` out of the types of `@sentry/node/nitro`, whose users may not have it.
  return plugin;
}

type ExportNode = {
  type: string;
  declaration?: { id?: { name?: string }; declarations?: { id?: { name?: string } }[] } | null;
  specifiers?: { exported?: { name?: string; value?: unknown } }[];
};

/**
 * Reads the names that the entry file exports, or returns `undefined` for a file that is not JavaScript. This does not
 * use `this.load()`, because awaiting it in `resolveId` never finishes in some Rolldown versions.
 */
async function readExportedNames(
  context: { parse: (code: string) => { body: unknown } },
  id: string,
): Promise<Set<unknown> | undefined> {
  try {
    const { body } = context.parse(await readFile(id.replace(/[?#].*$/, ''), 'utf8'));
    return getExportedNames(body as ExportNode[]);
  } catch {
    return undefined;
  }
}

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
