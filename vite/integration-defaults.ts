import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { API, SymbolFlags } from 'typescript/unstable/sync';

type Claim = 'yes' | 'no' | 'tracing';

interface ClaimedIntegration {
  exportName: string;
  claim: Claim;
  declarationFile: string;
}

export interface CheckEnabledByDefaultOptions {
  /** The package folder, for example `packages/browser`. Its `tsconfig.json` is used. */
  packageDir: string;
  /** The entry point users import from, relative to `packageDir`. */
  entryFile: string;
  /** The runtime exports of the entry point, used to get each integration's `name`. */
  entryExports: Record<string, unknown>;
  /**
   * Runs the SDK's `init` with the given options and returns the names of all integrations the
   * client ends up with when the user passes none. Must close the client again.
   */
  getDefaultIntegrationNames: (options: { tracesSampleRate?: number }) => Promise<string[]>;
  /** Exports to skip, with the reason. */
  skip?: Record<string, string>;
}

// `import.meta.url` is not a file URL in jsdom test environments, so find the root from the cwd.
const REPO_ROOT = findRepoRoot(process.cwd());

function findRepoRoot(dir: string): string {
  if (existsSync(path.join(dir, 'pnpm-workspace.yaml'))) {
    return dir;
  }
  const parent = path.dirname(dir);
  if (parent === dir) {
    throw new Error('Could not find the repository root.');
  }
  return findRepoRoot(parent);
}
const CLAIM_REGEX = /Enabled by default:\s*(Yes|No)\b(,\s*when tracing is enabled)?/;

/**
 * Returns a list of problems, one per integration whose "Enabled by default:" JSDoc line does not
 * match the defaults of the SDK it is exported from. An empty list means all claims are true.
 */
export async function checkEnabledByDefaultClaims(options: CheckEnabledByDefaultOptions): Promise<string[]> {
  const claims = getClaims(options.packageDir, options.entryFile);
  const problems: string[] = [];

  const defaults = new Set(await options.getDefaultIntegrationNames({}));
  const needsTracingRun = claims.some(c => c.claim === 'tracing');
  const tracingDefaults = needsTracingRun
    ? new Set(await options.getDefaultIntegrationNames({ tracesSampleRate: 1 }))
    : defaults;

  for (const { exportName, claim, declarationFile } of claims) {
    if (options.skip?.[exportName]) {
      continue;
    }

    const name = getIntegrationName(options.entryExports[exportName]);
    if (!name) {
      problems.push(`${exportName}: could not get the integration name by calling the export.`);
      continue;
    }

    const actual: Claim = defaults.has(name) ? 'yes' : tracingDefaults.has(name) ? 'tracing' : 'no';
    if (actual !== claim) {
      problems.push(
        `${exportName} (${name}): JSDoc in ${declarationFile} says "${formatClaim(claim)}", ` +
          `but the defaults of ${options.entryFile} say "${formatClaim(actual)}". ` +
          'Fix the JSDoc, or re-export the integration from this SDK with its own JSDoc.',
      );
    }
  }

  return problems;
}

function getClaims(packageDir: string, entryFile: string): ClaimedIntegration[] {
  const api = new API({ cwd: REPO_ROOT });
  try {
    const tsconfig = path.join(REPO_ROOT, packageDir, 'tsconfig.json');
    const project = api.updateSnapshot({ openProjects: [tsconfig] }).getProject(tsconfig);
    const sourceFile = project?.program.getSourceFile(path.join(REPO_ROOT, packageDir, entryFile));
    if (!project || !sourceFile) {
      throw new Error(`Could not load ${entryFile} with ${tsconfig}.`);
    }

    const { checker } = project;
    const moduleSymbol = checker.getSymbolAtLocation(sourceFile);
    if (!moduleSymbol) {
      throw new Error(`${entryFile} is not a module.`);
    }

    const claims: ClaimedIntegration[] = [];
    for (const exported of checker.getExportsOfModule(moduleSymbol)) {
      if (!exported.name.endsWith('Integration')) {
        continue;
      }

      // Follow re-exports one step at a time, so an SDK's own `const x = original` re-declaration
      // (with its own JSDoc) wins over the original declaration.
      let symbol = exported;
      // eslint-disable-next-line no-bitwise
      while (symbol.flags & SymbolFlags.Alias) {
        const next = checker.getImmediateAliasedSymbol(symbol);
        if (!next) {
          break;
        }
        symbol = next;
      }

      const match = checker.getDocumentationCommentOfSymbol(symbol).match(CLAIM_REGEX);
      if (!match) {
        continue;
      }

      claims.push({
        exportName: exported.name,
        claim: match[2] ? 'tracing' : match[1] === 'Yes' ? 'yes' : 'no',
        declarationFile: toRepoPath(symbol.declarations[0]?.path ?? '<unknown>'),
      });
    }
    return claims;
  } finally {
    api.close();
  }
}

function getIntegrationName(factory: unknown): string | undefined {
  if (typeof factory !== 'function') {
    return undefined;
  }

  // Some integrations require options. A proxy that returns itself for every property lets
  // them build without real values, since we only read `name`.
  const anyValue: unknown = new Proxy(function () {}, {
    get: (_target, prop) => (prop === Symbol.toPrimitive ? () => '' : anyValue),
    apply: () => anyValue,
  });

  for (const args of [[], [anyValue]]) {
    try {
      const integration = factory(...args) as { name?: unknown } | undefined;
      if (typeof integration?.name === 'string') {
        return integration.name;
      }
    } catch {
      // Try the next set of arguments.
    }
  }
  return undefined;
}

// The TS API lowercases paths on case-insensitive file systems. `realpathSync.native` restores the case.
function toRepoPath(file: string): string {
  let realFile = file;
  try {
    realFile = realpathSync.native(file);
  } catch {
    // Keep the path as the TS API reported it.
  }
  return path.relative(REPO_ROOT, realFile);
}

function formatClaim(claim: Claim): string {
  return claim === 'yes' ? 'Yes' : claim === 'no' ? 'No' : 'Yes, when tracing is enabled';
}

interface SdkWithInit {
  init(options: Record<string, unknown>): unknown;
  close(): PromiseLike<boolean>;
}

/**
 * Builds `getDefaultIntegrationNames` from an SDK's `init` and `close`. It captures the defaults
 * `init` resolves, sets up none of them, and adds integrations the client adds on its own.
 */
export function defaultIntegrationNamesFromInit(
  sdk: SdkWithInit,
): CheckEnabledByDefaultOptions['getDefaultIntegrationNames'] {
  return async options => {
    let names: string[] = [];
    const client = sdk.init({
      dsn: 'https://public@dsn.ingest.sentry.io/1337',
      ...options,
      integrations: (defaults: { name: string }[]) => {
        names = defaults.map(integration => integration.name);
        return [];
      },
    }) as { _integrations?: Record<string, unknown> } | undefined;

    const addedByClient = Object.keys(client?._integrations ?? {});
    await sdk.close();
    return [...names, ...addedByClient];
  };
}
