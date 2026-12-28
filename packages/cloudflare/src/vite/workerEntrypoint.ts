import { findClassesExtending, type ProgramBody } from '@sentry/bundler-plugins/rewriter';

const BASE_CLASSES = [
  ['DurableObject', 'durableObject'],
  ['WorkflowEntrypoint', 'workflow'],
  ['WorkerEntrypoint', 'workerEntrypoint'],
] as const;

export type DetectedClassKind = (typeof BASE_CLASSES)[number][1];

/**
 * Find top-level classes that (transitively, within this module) extend `DurableObject`,
 * `WorkflowEntrypoint` or `WorkerEntrypoint` imported from `cloudflare:workers`, keyed by class name.
 *
 * Only same-file base chains are resolvable here; a base class imported from
 * another module is invisible and relies on the config.
 */
export function detectWorkerClasses(ast: ProgramBody): Map<string, DetectedClassKind> {
  const detected = new Map<string, DetectedClassKind>();
  for (const [name, kind] of BASE_CLASSES) {
    for (const className of findClassesExtending(ast, { module: 'cloudflare:workers', name })) {
      detected.set(className, kind);
    }
  }
  return detected;
}
