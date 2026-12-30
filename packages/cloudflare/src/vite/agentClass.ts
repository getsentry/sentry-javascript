import { readFileSync } from 'node:fs';
import { DEFAULT_EXPORT, type ModuleShape, shapeFromAst, shapeFromSource, type SuperRef } from './moduleShape';
import type { BaseNode, ClassWrapperKind, ProgramBody } from './transform';

/**
 * Base classes and the wrapper kind of their subclasses, keyed by the module specifier they are imported
 * from. A subclass extends one of them directly or through a chain of local/imported subclasses.
 *
 * `McpAgent`, `AIChatAgent` and `Think` all extend `Agent` themselves, but they live in packages
 * whose sources we never walk into (see {@link followImport}), so each needs its own entry.
 */
const BASE_CLASSES: Record<string, Record<string, ClassWrapperKind>> = {
  agents: { Agent: 'agent' },
  'agents/mcp': { McpAgent: 'agent' },
  '@cloudflare/ai-chat': { AIChatAgent: 'agent' },
  '@cloudflare/think': { Think: 'agent' },
  'cloudflare:workers': { DurableObject: 'durableObject', WorkflowEntrypoint: 'workflow' },
};

/**
 * How many modules deep the base-class chain is followed. Guards against pathological module graphs;
 * real Agent hierarchies are only a few levels deep.
 */
const MAX_DEPTH = 8;

/**
 * The subset of the Vite/Rollup plugin context needed to walk the module graph.
 *
 * `resolve` is optional: without it detection still works, but only for base-class chains declared
 * inside the entry module itself. `readFile` is injectable for tests and defaults to reading disk.
 *
 * Deliberately **no `load`**: awaiting the plugin context's `load()` from inside a `transform` hook
 * deadlocks the build — the module cannot finish loading while its own transform is still pending
 * (Rollup documents this hazard, and Vite's Rolldown pipeline is stricter still). Sibling modules
 * are therefore read straight off disk; see {@link getModuleShape}.
 */
export interface ModuleResolver {
  resolve?(source: string, importer: string): Promise<{ id: string } | null | undefined>;
  readFile?(id: string): string | undefined;
}

interface DetectContext {
  resolver: ModuleResolver;
  modules: Map<string, ModuleShape | undefined>;
}

/**
 * Find the wrapper kind of each of `candidates` (class names in the entry module) by its base class. A
 * name that no known base class matches is not in the result.
 *
 * An Agent is a Durable Object under the hood, so wrangler configures it as one and the transform
 * would otherwise reach for `instrumentDurableObjectWithSentry`. Detecting the Agent base chain lets
 * it pick `instrumentAgentWithSentry` instead, which adds the Agent-specific telemetry on top.
 *
 * Unlike `WorkerEntrypoint` detection, the chain is followed *across* modules: base classes commonly
 * live in their own file (`import { MyBase } from './base'`), and there is no runtime fallback that
 * would catch a missed one. Resolution stops at package boundaries — a base class imported from
 * `node_modules` is only recognized when it is one of {@link BASE_CLASSES}.
 */
async function detectClassKinds(
  ast: ProgramBody,
  entryId: string,
  candidates: Iterable<string>,
  resolver: ModuleResolver,
): Promise<Map<string, ClassWrapperKind>> {
  // The entry's shape comes from the AST the plugin already parsed; sibling modules are parsed
  // from their source on disk.
  const ctx: DetectContext = { resolver, modules: new Map([[entryId, shapeFromAst(ast)]]) };

  const detected = new Map<string, ClassWrapperKind>();
  for (const name of candidates) {
    // A fresh cycle guard per candidate: a shared one would record "no known base" for bindings
    // visited while resolving an earlier candidate that turned out to be unrelated.
    const kind = await findBindingKind(ctx, entryId, name, 0, new Set());
    if (kind) detected.set(name, kind);
  }
  return detected;
}

/** The wrapper kind of each class that the entry module exports, see {@link detectClassKinds}. */
export function detectExportedClasses(
  ast: ProgramBody,
  entryId: string,
  resolver: ModuleResolver,
): Promise<Map<string, ClassWrapperKind>> {
  return detectClassKinds(ast, entryId, collectClassExportNames(ast), resolver);
}

/** The classes that are Durable Objects. An Agent is one too. */
export function durableObjectNames(classWrappers: Map<string, ClassWrapperKind>): string[] {
  return [...classWrappers].filter(([, kind]) => kind === 'durableObject' || kind === 'agent').map(([name]) => name);
}

/** The names of `candidates` that are Agents, see {@link detectClassKinds}. */
export async function detectAgentClasses(...args: Parameters<typeof detectClassKinds>): Promise<Set<string>> {
  return new Set([...(await detectClassKinds(...args))].filter(([, kind]) => kind === 'agent').map(([name]) => name));
}

/**
 * The entry-module binding names a configured class name could refer to — a class declared under
 * that name, an import of it from another module, a `export { X } from './x'` re-export, or the
 * local binding an `export { Local as Configured }` specifier aliases.
 *
 * Keeps detection (which reads and scans other modules) off names no binding points at.
 */
export function collectAgentCandidates(ast: ProgramBody, configuredNames: Iterable<string>): Set<string> {
  const shape = shapeFromAst(ast);
  const candidates = new Set<string>();

  const isResolvable = (name: string): boolean =>
    shape.classes.has(name) || shape.imports.has(name) || shape.reexports.has(name);

  for (const configured of configuredNames) {
    if (isResolvable(configured)) {
      candidates.add(configured);
    }
    const local = shape.localExports.get(configured);
    if (local && isResolvable(local)) {
      candidates.add(local);
    }
  }

  return candidates;
}

/**
 * The names under which a module exports a class or a binding that can refer to one: `export class A`, `export { A }`
 * and `export { A } from '...'`.
 */
function collectClassExportNames(ast: ProgramBody): string[] {
  const shape = shapeFromAst(ast);
  const names = [...shape.localExports.keys(), ...shape.reexports.keys()];
  for (const node of ast.body) {
    const { declaration } = node as BaseNode & { declaration?: { type: string; id?: { name?: string } } | null };
    if (node.type === 'ExportNamedDeclaration' && declaration?.type === 'ClassDeclaration' && declaration.id?.name) {
      names.push(declaration.id.name);
    }
  }
  return names.filter(name => name !== DEFAULT_EXPORT);
}

async function findBindingKind(
  ctx: DetectContext,
  moduleId: string,
  name: string,
  depth: number,
  visited: Set<string>,
): Promise<ClassWrapperKind | undefined> {
  if (depth > MAX_DEPTH) return undefined;

  const key = `${moduleId} ${name}`;
  if (visited.has(key)) return undefined;
  visited.add(key);

  const shape = await getModuleShape(ctx, moduleId);
  if (!shape) return undefined;

  if (shape.classes.has(name)) {
    return findSuperKind(ctx, shape, moduleId, shape.classes.get(name), depth, visited);
  }

  const imported = shape.imports.get(name);
  if (imported) {
    return followImport(ctx, moduleId, imported.source, imported.imported, depth, visited);
  }

  if (name === DEFAULT_EXPORT) {
    if (shape.defaultExportIsClass) {
      return findSuperKind(ctx, shape, moduleId, shape.defaultExportSuper, depth, visited);
    }
    if (shape.defaultExportName) {
      return findBindingKind(ctx, moduleId, shape.defaultExportName, depth + 1, visited);
    }
  }

  // `export { Local as Requested }` — the caller asked by exported name.
  const localName = shape.localExports.get(name);
  if (localName) {
    return findBindingKind(ctx, moduleId, localName, depth + 1, visited);
  }

  const reexport = shape.reexports.get(name);
  if (reexport) {
    return followImport(ctx, moduleId, reexport.source, reexport.imported, depth, visited);
  }

  // Barrel modules (`export * from './base'`) don't name the binding, so every star source is a
  // candidate home for it.
  for (const source of shape.starExports) {
    const kind = await followImport(ctx, moduleId, source, name, depth, visited);
    if (kind) return kind;
  }

  return undefined;
}

/**
 * The wrapper kind of the known base that a superclass reference resolves to: a bare identifier (imported, or a
 * subclass declared in the same module) or `ns.Agent` off a namespace import.
 */
async function findSuperKind(
  ctx: DetectContext,
  shape: ModuleShape,
  moduleId: string,
  superClass: SuperRef | undefined,
  depth: number,
  visited: Set<string>,
): Promise<ClassWrapperKind | undefined> {
  if (!superClass) return undefined;

  if (superClass.kind === 'identifier') {
    return findBindingKind(ctx, moduleId, superClass.name, depth + 1, visited);
  }

  const source = shape.namespaces.get(superClass.object);
  if (source) {
    return followImport(ctx, moduleId, source, superClass.property, depth, visited);
  }

  return undefined;
}

/** Resolve an import to its module and continue the search there, stopping at package boundaries. */
async function followImport(
  ctx: DetectContext,
  importerId: string,
  source: string,
  importedName: string,
  depth: number,
  visited: Set<string>,
): Promise<ClassWrapperKind | undefined> {
  const known = BASE_CLASSES[source]?.[importedName];
  if (known) return known;

  if (!ctx.resolver.resolve) return undefined;

  let resolved: { id: string } | null | undefined;
  try {
    resolved = await ctx.resolver.resolve(source, importerId);
  } catch {
    return undefined;
  }
  if (!resolved?.id) return undefined;

  // Third-party sources are not walked: they are large, may not be plain JS by the time we see
  // them, and any base worth knowing about is listed in BASE_CLASSES.
  if (resolved.id.includes('/node_modules/') || resolved.id.includes('\\node_modules\\')) return undefined;

  return findBindingKind(ctx, resolved.id, importedName, depth + 1, visited);
}

async function getModuleShape(ctx: DetectContext, moduleId: string): Promise<ModuleShape | undefined> {
  if (ctx.modules.has(moduleId)) return ctx.modules.get(moduleId);

  let shape: ModuleShape | undefined;
  try {
    const code = ctx.resolver.readFile
      ? ctx.resolver.readFile(moduleId)
      : readFileSync(moduleId.replace(/[?#].*$/, ''), 'utf8');
    if (typeof code === 'string') {
      shape = shapeFromSource(code, moduleId);
    }
  } catch {
    // Unreadable or not a source file, treat as "no known base" rather than failing the build.
  }

  ctx.modules.set(moduleId, shape);
  return shape;
}
