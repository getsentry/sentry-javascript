import type { RewriteRule } from '../rewriter';

type FlagValues = Record<string, boolean | undefined>;
export type RuntimeFlagValues = { client: FlagValues; server: FlagValues };

type ViteConfigEnv = { command?: string; isSsrBuild?: boolean; ssrBuild?: boolean };

type FlagReplacementHooks = {
  config?: {
    order: 'post';
    handler: (userConfig?: { build?: { ssr?: unknown } }, env?: ViteConfigEnv) => { define: FlagValues } | undefined;
  };
  configEnvironment?: (name: string, config: { consumer?: string }) => { define: FlagValues } | undefined;
};

/**
 * Vite replaces the flags itself, through `define`. Rollup has no
 * `define`, so a rule replaces them.
 *
 * The flags in `runtimeReplacementValues` only apply to the client or only to the server builds. Vite 4 and 5 build
 * the client and the server with their own config, Vite 6+ can build both from one config, as environments.
 */
export function createFlagReplacement(
  buildTool: 'rollup' | 'vite',
  replacementValues: FlagValues,
  runtimeReplacementValues: RuntimeFlagValues = { client: {}, server: {} },
): { hooks: FlagReplacementHooks; rules: RewriteRule[] } {
  const hasFlags = Object.keys(replacementValues).length > 0;

  if (buildTool === 'vite') {
    return { hooks: createViteDefineHooks(replacementValues, runtimeReplacementValues), rules: [] };
  }

  return { hooks: {}, rules: hasFlags ? [flagReplacementRule(replacementValues)] : [] };
}

function createViteDefineHooks(
  replacementValues: FlagValues,
  runtimeReplacementValues: RuntimeFlagValues,
): FlagReplacementHooks {
  const runtimeFlags = [
    ...new Set([...Object.keys(runtimeReplacementValues.client), ...Object.keys(runtimeReplacementValues.server)]),
  ];
  const hooks: FlagReplacementHooks = {};

  if (Object.keys(replacementValues).length > 0 || runtimeFlags.length > 0) {
    // `post`, so `build.ssr` from framework plugins (SvelteKit) is already set, since Vite 4 and 5 only reflect
    // `--ssr` or the inline config in `isSsrBuild`.
    hooks.config = {
      order: 'post',
      handler: (userConfig, env) => {
        const isSsrBuild = !!(env?.isSsrBuild || env?.ssrBuild || userConfig?.build?.ssr);
        const define = {
          ...replacementValues,
          ...(env?.command === 'build' ? runtimeReplacementValues[isSsrBuild ? 'server' : 'client'] : {}),
        };

        return Object.keys(define).length > 0 ? { define } : undefined;
      },
    };
  }

  if (runtimeFlags.length > 0) {
    // Vite 6+ only. Sets every runtime flag in each environment, so it also undoes what `config` set when one config
    // builds both the client and the server.
    hooks.configEnvironment = (name, config) => {
      // Vite only resolves `consumer` after this hook, and defaults it to `client` for the `client` environment.
      const consumer = config.consumer ?? (name === 'client' ? 'client' : 'server');
      const values = runtimeReplacementValues[consumer === 'client' ? 'client' : 'server'];

      return { define: Object.fromEntries(runtimeFlags.map(flag => [flag, values[flag] ?? true])) };
    };
  }

  return hooks;
}

function flagReplacementRule(replacementValues: FlagValues): RewriteRule {
  return {
    name: 'bundle-size-flags',
    include: { code: /__(?:SENTRY|RRWEB)_/ },
    apply({ code, state }) {
      for (const [flag, value] of Object.entries(replacementValues)) {
        for (let start = code.indexOf(flag); start !== -1; start = code.indexOf(flag, start + flag.length)) {
          state.replace(start, start + flag.length, String(value));
        }
      }
    },
  };
}
