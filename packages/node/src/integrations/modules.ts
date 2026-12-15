import { existsSync, readFile, readFileSync } from 'node:fs';
import { Module } from 'node:module';
import { debug, defineIntegration, type Event, type IntegrationFn, suppressTracing } from '@sentry/core';
import { _INTERNAL_safeUnref, collectInstalledModules, collectInstalledModulesAsync } from '@sentry/core/server';
import { DEBUG_BUILD } from '../debug-build';

type ModuleInfo = Record<string, string>;

let moduleCache: ModuleInfo | undefined;
let pendingModules: Promise<ModuleInfo | undefined> | undefined;

/**
 * How long events wait for the reads. Waiting events take up space in the client's event buffer, which drops events when
 * it is full, and use up the timeout of `flush()`. So on a slow disk, it is better to send them without modules.
 */
const MAX_WAIT_MS = 200;

const INTEGRATION_NAME = 'Modules' as const;

declare const __SENTRY_SERVER_MODULES__: Record<string, string> | string;

/** Reads the module versions that a bundler injected at build time. */
function getServerModules(): Record<string, string> {
  let serverModules: Record<string, string> | string | undefined;
  try {
    // The only reference to the placeholder, so a bundler that replaces it inlines the versions once.
    serverModules = __SENTRY_SERVER_MODULES__;
  } catch {
    // Not replaced at build time
    return {};
  }
  if (typeof serverModules !== 'string') {
    return serverModules || {};
  }
  // Next.js Turbopack builds pass JSON, because `compiler.defineServer` only accepts strings.
  try {
    return JSON.parse(serverModules) as Record<string, string>;
  } catch {
    return {};
  }
}

const _modulesIntegration = (() => {
  return {
    name: INTEGRATION_NAME,
    processEvent(event) {
      const modules = getAvailableModules();
      return modules ? addModules(event, modules) : loadModules().then(loaded => addModules(event, loaded));
    },
    getModules: _getModules,
  };
}) satisfies IntegrationFn;

/**
 * Adds the app's packages to the event. Versions injected at build time (e.g. by the Next.js SDK) are used as is.
 * Otherwise, it uses exact installed versions where they resolve from the entry file, and declared ranges for the rest.
 */
export const modulesIntegration = /* @__PURE__ */ defineIntegration(_modulesIntegration);

function addModules(event: Event, modules: ModuleInfo | undefined): Event {
  if (modules) {
    event.modules = { ...event.modules, ...modules };
  }
  return event;
}

// Neither reader throws or rejects on the many missing files. That would pause the debugger each time when
// localVariables captures caught exceptions, which trips its rate limit.
function readFileIfExists(path: string): string | undefined {
  try {
    return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
  } catch {
    return undefined;
  }
}

function readFileIfExistsAsync(path: string): Promise<string | undefined> {
  return new Promise(resolve => {
    readFile(path, 'utf8', (error, content) => resolve(error ? undefined : content));
  });
}

/** Files loaded through the CommonJS loader, which includes CommonJS packages imported from ESM. */
function getLoadedCommonJsFiles(): string[] {
  try {
    return Object.keys((Module as { _cache?: Record<string, unknown> })._cache || {});
  } catch {
    return [];
  }
}

function getCollectOptions(): { entryPath: string | undefined; cwd: string; loadedFiles: string[] } {
  return { entryPath: process.argv[1], cwd: process.cwd(), loadedFiles: getLoadedCommonJsFiles() };
}

/** The modules that are known without reading files: cached ones, or exact versions that the build resolved. */
function getAvailableModules(): ModuleInfo | undefined {
  if (!moduleCache) {
    const serverModules = getServerModules();
    if (Object.keys(serverModules).length) {
      moduleCache = serverModules;
    }
  }
  return moduleCache;
}

/**
 * Reads the modules once, without blocking the event loop. All events share the reads and the time limit. After the
 * limit, events get no modules until the reads are done.
 */
function loadModules(): Promise<ModuleInfo | undefined> {
  if (!pendingModules) {
    // The reads run in the context of the captured event, so the fs integration would add their spans to its trace.
    const reads = suppressTracing(() =>
      collectInstalledModulesAsync({ readFile: readFileIfExistsAsync, ...getCollectOptions() }),
    ).then(modules => (moduleCache = modules));
    const timeLimit = new Promise<undefined>(resolve => {
      _INTERNAL_safeUnref(
        setTimeout(() => {
          DEBUG_BUILD &&
            !moduleCache &&
            debug.log(`[Modules] Still reading module versions after ${MAX_WAIT_MS} ms, sending events without them.`);
          resolve(undefined);
        }, MAX_WAIT_MS),
      );
    });
    pendingModules = Promise.race([reads, timeLimit]);
  }
  return pendingModules;
}

/** Fetches the list of modules and the versions loaded by the entry file for your node.js app. */
function _getModules(): ModuleInfo {
  return (
    getAvailableModules() ||
    (moduleCache = collectInstalledModules({ readFile: readFileIfExists, ...getCollectOptions() }))
  );
}
