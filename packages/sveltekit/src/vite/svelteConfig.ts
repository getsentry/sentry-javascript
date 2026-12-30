import { escapeStringForRegex, parseSemver } from '@sentry/core';
import type { Builder } from '@sveltejs/kit';
import * as fs from 'fs';
import { createRequire } from 'module';
import * as os from 'os';
import * as path from 'path';
import * as url from 'url';
import type { SupportedSvelteKitAdapters } from './detectAdapter';
import type { ResolvedKitConfig } from './kitConfig';

/**
 * The contents of a `svelte.config.js` file. SvelteKit 3 removed this file; it only exists in
 * SvelteKit 1 and 2, where all SvelteKit options are nested under `kit`.
 */
export type SvelteConfigFileContents = {
  kit?: ResolvedKitConfig;
};

/**
 * Imports the svelte.config.js file and returns the config object.
 * The sveltekit plugins import the config in the same way.
 * See: https://github.com/sveltejs/kit/blob/master/packages/kit/src/core/config/index.js#L63
 *
 * Only a fallback now - the config is read from the SvelteKit Vite plugin instead, and SvelteKit 3
 * removed this file entirely (see `kitConfig.ts`).
 */
export async function loadSvelteConfig(): Promise<SvelteConfigFileContents> {
  // This can only be .js (see https://github.com/sveltejs/kit/pull/4031#issuecomment-1049475388)
  const SVELTE_CONFIG_FILE = 'svelte.config.js';

  const configFile = path.join(process.cwd(), SVELTE_CONFIG_FILE);

  try {
    if (!fs.existsSync(configFile)) {
      return {};
    }
    const svelteConfigModule = await import(`${url.pathToFileURL(configFile).href}`);

    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    return (svelteConfigModule?.default as SvelteConfigFileContents) || {};
  } catch (e) {
    console.warn("[Source Maps Plugin] Couldn't load svelte.config.js:");
    console.log(e);

    return {};
  }
}

/**
 * Reads a custom hooks directory from the SvelteKit config. In case no custom hooks
 * directory is specified, the default directory is returned.
 */
export function getHooksFileName(kitConfig: ResolvedKitConfig, hookType: 'client' | 'server'): string {
  return kitConfig.files?.hooks?.[hookType] || `src/hooks.${hookType}`;
}

/** The extensions an entry file given without one, like the hooks files, can have. */
export function getEntryFileExtensions(kitConfig: ResolvedKitConfig): string[] {
  return [...new Set([...(kitConfig.moduleExtensions ?? ['.js', '.ts']), '.mjs', '.mts'])];
}

/**
 * Matches the Vite module ids of SvelteKit entry files given without an extension, like the hooks files: the file with
 * one of SvelteKit's module extensions, or the `index` file of a directory by that name, which SvelteKit also accepts.
 */
export function makeEntryFileMatcher(kitConfig: ResolvedKitConfig, entryPaths: string[]): (id: string) => boolean {
  const extensionPattern = getEntryFileExtensions(kitConfig)
    .map(extension => escapeStringForRegex(extension.replace(/^\./, '')))
    .join('|');
  const pathPattern = entryPaths.map(escapeStringForRegex).join('|');
  // oxlint-disable-next-line sdk/no-regexp-constructor -- not end user input + escaped anyway
  const entryFileRegexp = new RegExp(`/(?:${pathPattern})(?:/index)?\\.(?:${extensionPattern})$`);

  // Vite appends queries like `?v=123` to module ids.
  return id => entryFileRegexp.test(id.split('?')[0] ?? id);
}

/**
 * Attempts to read a custom output directory that can be specified in the options
 * of a SvelteKit adapter. If no custom output directory is specified, the default
 * directory is returned.
 */
export async function getAdapterOutputDir(
  kitConfig: ResolvedKitConfig,
  adapter: SupportedSvelteKitAdapters,
  viteRoot?: string,
): Promise<string> {
  if (adapter === 'node') {
    return getNodeAdapterOutputDir(kitConfig, viteRoot && getBuilderRoot(viteRoot));
  }
  if (adapter === 'cloudflare') {
    // Cloudflare outputs to outDir\cloudflare as the output dir
    return path.join(kitConfig.outDir || '.svelte-kit', 'cloudflare');
  }

  // Auto and Vercel adapters simply use config.kit.outDir
  // Let's also use this directory for the 'other' case
  return path.join(kitConfig.outDir || '.svelte-kit', 'output');
}

/**
 * To get the Node adapter output directory, we have to apply a hack and call the adapter's adapt method
 * with a custom adapter `Builder` that only calls the `writeClient` method.
 * This method is the first method that is called with the output directory.
 * Once we obtained the output directory, we throw an error to exit the adapter.
 *
 * see: https://github.com/sveltejs/kit/blob/master/packages/adapter-node/index.js#L17
 */
async function getNodeAdapterOutputDir(kitConfig: ResolvedKitConfig, builderRoot?: string): Promise<string> {
  // 'build' is the default output dir for the node adapter
  let outputDir = 'build';

  if (!kitConfig.adapter) {
    return outputDir;
  }

  const nodeAdapter = kitConfig.adapter;

  const adapterBuilder: Builder = {
    writeClient(dest: string) {
      // Strip only the trailing client dir, the real app path can have `client` folders too
      const clientDirSuffix = `/client${kitConfig.paths?.base || ''}`;
      outputDir = dest.endsWith(clientDirSuffix)
        ? dest.slice(0, -clientDirSuffix.length)
        : dest.replace(/\/client.*/, '');
      throw new Error('We got what we came for, throwing to exit the adapter');
    },
    // @ts-expect-error - No need to implement the other methods
    log: {
      minor() {},
    },
    getBuildDirectory: () => '',
    rimraf: () => {},
    mkdirp: () => {},

    // SvelteKit 3 passes the kit config directly (`config.paths`), SvelteKit 2 nests it (`config.kit.paths`)
    config: {
      paths: {
        base: kitConfig.paths?.base || '',
      },
      kit: {
        // @ts-expect-error - the builder expects a validated config but for our purpose it's fine to just pass this partial config
        paths: {
          base: kitConfig.paths?.base || '',
        },
      },
    },
  };

  // `@sveltejs/adapter-node` v6 deletes its (relative) output dir with `fs.rmSync` before it touches the
  // builder, so our no-op `rimraf` doesn't help. Running `adapt()` from an empty temp cwd keeps it from
  // wiping the user's real build output. The rm and `writeClient` both run synchronously, so the cwd is
  // only changed for the synchronous part of the call and no other code observes it.
  // The cwd and root mirror the real paths inside the temp dir, so that an `out` like `../dist` stays in it
  // and can be mapped back to the real app.
  const originalCwd = process.cwd();
  let sandboxDir: string | undefined;
  let adaptResult: unknown;
  try {
    const sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sentry-sveltekit-')));
    sandboxDir = sandbox;
    const toSandboxPath = (realPath: string): string =>
      path.join(sandbox, path.relative(path.parse(realPath).root, realPath));
    if (builderRoot) {
      // @ts-expect-error - `root` exists from SvelteKit 3.6 on
      adapterBuilder.root = toSandboxPath(builderRoot);
    }
    const sandboxCwd = toSandboxPath(originalCwd);
    fs.mkdirSync(sandboxCwd, { recursive: true });
    process.chdir(sandboxCwd);
    adaptResult = nodeAdapter.adapt(adapterBuilder);
  } catch {
    // We expect the adapter to throw in writeClient!
  } finally {
    if (process.cwd() !== originalCwd) {
      process.chdir(originalCwd);
    }
  }

  try {
    await adaptResult;
  } catch {
    // We expect the adapter to throw in writeClient!
  }

  if (sandboxDir) {
    // Newer Node adapters return absolute paths, so map them back to the real app.
    if (outputDir.startsWith(`${sandboxDir}${path.sep}`)) {
      const realOutputDir = path.join(path.parse(originalCwd).root, path.relative(sandboxDir, outputDir));
      outputDir = path.relative(originalCwd, realOutputDir).split(path.sep).join('/');
    }
    fs.rmSync(sandboxDir, { recursive: true, force: true });
  }

  return outputDir;
}

/**
 * The output dir that server stack frames are matched against at runtime: relative to the dir the adapter resolves
 * `out` from, and without leading `../`, as often only the output dir itself is deployed.
 */
export function getRuntimeOutputDir(outputDir: string, adapter: SupportedSvelteKitAdapters, viteRoot?: string): string {
  const baseDir = (adapter === 'node' && viteRoot && getBuilderRoot(viteRoot)) || process.cwd();
  return path
    .relative(baseDir, path.resolve(outputDir))
    .split(path.sep)
    .join('/')
    .replace(/^(\.\.\/)+/, '');
}

/**
 * SvelteKit 3.6+ sets `builder.root` to the Vite root, and `@sveltejs/adapter-node` 6.0.8+ resolves its
 * output dir against it. Older Kit versions don't set it, so the adapter resolves against the cwd.
 */
function getBuilderRoot(viteRoot: string): string | undefined {
  try {
    const kitPackageJson = createRequire(path.join(viteRoot, 'package.json')).resolve('@sveltejs/kit/package.json');
    const { version } = JSON.parse(fs.readFileSync(kitPackageJson, 'utf8')) as { version: string };
    const { major = 0, minor = 0 } = parseSemver(version);
    return major > 3 || (major === 3 && minor >= 6) ? viteRoot : undefined;
  } catch {
    return undefined;
  }
}
