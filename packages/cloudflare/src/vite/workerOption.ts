import { resolve } from 'node:path';
import { ENTRY_FILE_REGEX, type ResolvedWorkerConfig } from './wranglerConfig';

/**
 * Describes a Worker that no `cloudflare.config.ts` or wrangler config describes, such as a Worker
 * that Alchemy builds and deploys through the Cloudflare API.
 */
export interface WorkerOption {
  /**
   * The Worker entry: a JS or TS file relative to the Vite root (or absolute), or a package export
   * or virtual module for Vite to resolve.
   */
  main: string;
  /** The name of the deployed Worker, reported as the default `serverName`. */
  name?: string;
  /** The `compatibility_date` of the Worker, reported as the runtime version. */
  compatibilityDate?: string;
  /**
   * This Worker's own Durable Objects, keyed by binding name, e.g. `{ COUNTER: 'Counter' }`. Each
   * class is wrapped with `instrumentDurableObjectWithSentry` and each binding is added to
   * `rpcTracePropagationBindings`.
   */
  durableObjects?: Record<string, string>;
  /** Class names of this Worker's Workflows, wrapped with `instrumentWorkflowWithSentry`. */
  workflows?: string[];
  /** Names of `WorkerEntrypoint` classes the entry exports, wrapped with `withSentry`. */
  entrypoints?: string[];
}

export function resolveWorkerOption(root: string, worker: WorkerOption): ResolvedWorkerConfig {
  const { main, name, compatibilityDate, durableObjects = {}, workflows = [], entrypoints = [] } = worker;
  const durableObjectBindings = Object.entries(durableObjects);

  return {
    config: {
      name,
      compatibilityDate,
      main: ENTRY_FILE_REGEX.test(main) ? resolve(root, main) : main,
      durableObjects: durableObjectBindings.map(([bindingName, className]) => ({ name: bindingName, className })),
      workflows: workflows.map(className => ({ name: className, className })),
      workerEntrypoints: entrypoints,
      sameWorkerBindings: durableObjectBindings.map(([bindingName, className]) => ({ bindingName, className })),
    },
    configDir: root,
  };
}
