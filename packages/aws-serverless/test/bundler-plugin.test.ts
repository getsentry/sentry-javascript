import type { SentryEsbuildPluginOptions } from '@sentry/node/esbuild';
import * as fs from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { sentryEsbuildPlugin } from '../src/bundler-plugin/esbuild';

const nodePlugin = vi.hoisted(() => vi.fn());
vi.mock('@sentry/node/esbuild', () => ({ sentryEsbuildPlugin: nodePlugin }));

describe('@sentry/aws-serverless bundler plugin', () => {
  // `@sentry/server-utils` is not installed next to this package, so a wrong path breaks the build of every app
  // that bundles an instrumented package.
  it('points the injected imports at the entry that ships `@sentry/server-utils`', () => {
    sentryEsbuildPlugin({ org: 'my-org' });

    const options = nodePlugin.mock.calls[0]?.[0] as SentryEsbuildPluginOptions;
    expect(options.org).toBe('my-org');
    expect(options.runtimeEntry?.import).toMatch(/[\\/]esm[\\/]server-utils\.js$/);
    expect(options.runtimeEntry?.require).toMatch(/[\\/]cjs[\\/]server-utils\.js$/);
    expect(fs.existsSync(`${import.meta.dirname}/../src/server-utils.ts`)).toBe(true);
  });
});
