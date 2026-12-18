import { describe, expect, it } from 'vitest';
import { createFlagReplacement } from '../../src/rollup/flag-replacement';

describe('createFlagReplacement', () => {
  const runtimeValues = { client: { __SENTRY_TRACING__: false }, server: {} };

  it('sets the runtime flags of the build in `config`, for Vite 4 and 5', () => {
    const { hooks } = createFlagReplacement('vite', { __SENTRY_DEBUG__: false }, runtimeValues);

    // After framework plugins such as SvelteKit's, which set `build.ssr` in their own `config` hook.
    expect(hooks.config?.order).toBe('post');
    expect(hooks.config?.handler({}, { command: 'build' })).toEqual({
      define: { __SENTRY_DEBUG__: false, __SENTRY_TRACING__: false },
    });
    expect(hooks.config?.handler({}, { command: 'build', isSsrBuild: true })).toEqual({
      define: { __SENTRY_DEBUG__: false },
    });
    expect(hooks.config?.handler({}, { command: 'build', ssrBuild: true })).toEqual({
      define: { __SENTRY_DEBUG__: false },
    });
    expect(hooks.config?.handler({ build: { ssr: 'src/server.js' } }, { command: 'build', isSsrBuild: false })).toEqual(
      {
        define: { __SENTRY_DEBUG__: false },
      },
    );
  });

  it('leaves the runtime flags out of `config` for the dev server, which serves the client and SSR with one config', () => {
    const { hooks } = createFlagReplacement('vite', {}, runtimeValues);

    expect(hooks.config?.handler({}, { command: 'serve' })).toBeUndefined();
  });

  it('sets every runtime flag for each environment, so the server keeps tracing when one config builds both', () => {
    const { hooks } = createFlagReplacement('vite', {}, runtimeValues);

    expect(hooks.configEnvironment?.('client', {})).toEqual({ define: { __SENTRY_TRACING__: false } });
    expect(hooks.configEnvironment?.('ssr', {})).toEqual({ define: { __SENTRY_TRACING__: true } });
    expect(hooks.configEnvironment?.('edge', { consumer: 'client' })).toEqual({
      define: { __SENTRY_TRACING__: false },
    });
  });

  it('adds no `configEnvironment` hook without runtime flags', () => {
    const { hooks } = createFlagReplacement('vite', { __SENTRY_DEBUG__: false });

    expect(hooks.configEnvironment).toBeUndefined();
  });

  it('ignores the runtime flags in Rollup builds', () => {
    const { hooks, rules } = createFlagReplacement('rollup', {}, runtimeValues);

    expect(hooks).toEqual({});
    expect(rules).toEqual([]);
  });
});
