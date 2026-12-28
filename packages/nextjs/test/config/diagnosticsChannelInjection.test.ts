import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { isAbsolute } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BUNDLE_SAFE_INSTRUMENTED_PACKAGES,
  externalizeOrchestrionRuntimePackages,
  filterInstrumentedExternals,
  getOrchestrionForwarderSpecifier,
} from '../../src/config/diagnosticsChannelInjection';
import type { BundlerInfo } from '../../src/config/withSentryConfig/getFinalConfigObjectBundlerUtils';
import {
  getServerExternalPackagesPatch,
  resolveBuildTimeInstrumentationOption,
} from '../../src/config/withSentryConfig/getFinalConfigObjectBundlerUtils';

describe('filterInstrumentedExternals', () => {
  it('removes the given packages, keeps the rest', () => {
    expect(
      filterInstrumentedExternals(['express', 'pg', 'pg-pool', 'ioredis', 'mongodb'], ['pg', 'pg-pool', 'ioredis']),
    ).toEqual(['express', 'mongodb']);
  });

  it('is a no-op with an empty bundle list', () => {
    expect(filterInstrumentedExternals(['express', 'pg'], [])).toEqual(['express', 'pg']);
  });
});

describe('getServerExternalPackagesPatch (build-time instrumentation)', () => {
  it('keeps everything external except the bundle-safe allowlist, and adds the runtime machinery', () => {
    const patch = getServerExternalPackagesPatch({}, 16, true);
    const externals = patch.serverExternalPackages ?? [];

    // Only the verified bundle-safe packages leave the external list (→ build-time loader).
    for (const name of BUNDLE_SAFE_INSTRUMENTED_PACKAGES) {
      expect(externals).not.toContain(name);
    }
    // Other instrumented packages stay external (→ runtime module hook).
    expect(externals).toContain('mysql');
    expect(externals).toContain('pg');
    expect(externals).toContain('pg-pool');
    // The runtime injection package must be external for the runtime hook to work.
    expect(externals).toContain('@sentry/server-runtime-injection');
  });

  it('respects user-provided externals even for bundle-safe packages', () => {
    const patch = getServerExternalPackagesPatch({ serverExternalPackages: ['ioredis'] }, 16, true);
    expect(patch.serverExternalPackages).toContain('ioredis');
  });

  it('keeps a bundle-safe package external when its integration is excluded', () => {
    const patch = getServerExternalPackagesPatch({}, 16, { exclude: ['Redis'] });
    expect(patch.serverExternalPackages).toContain('ioredis');
  });

  it('is unchanged when build-time instrumentation is off', () => {
    const patch = getServerExternalPackagesPatch({}, 16, false);
    const externals = patch.serverExternalPackages ?? [];
    expect(externals).toContain('ioredis');
    expect(externals).toContain('mysql');
    expect(externals).not.toContain('@apm-js-collab/tracing-hooks');
  });
});

describe('getServerExternalPackagesPatch (Bun and Deno)', () => {
  const originalVersions = Object.getOwnPropertyDescriptor(process, 'versions')!;

  afterEach(() => {
    Object.defineProperty(process, 'versions', originalVersions);
  });

  it('makes @sentry/nextjs external when the build runs on Bun', () => {
    Object.defineProperty(process, 'versions', { ...originalVersions, value: { ...process.versions, bun: '1.4.2' } });

    const patch = getServerExternalPackagesPatch({}, 16, false);

    expect(patch.serverExternalPackages).toContain('@sentry/nextjs');
  });

  it('makes @sentry/nextjs external when the build runs on Deno', () => {
    Object.defineProperty(process, 'versions', { ...originalVersions, value: { ...process.versions, deno: '2.9.0' } });

    const patch = getServerExternalPackagesPatch({}, 16, false);

    expect(patch.serverExternalPackages).toContain('@sentry/nextjs');
  });

  it('keeps @sentry/nextjs bundled on Bun when it is in transpilePackages', () => {
    Object.defineProperty(process, 'versions', { ...originalVersions, value: { ...process.versions, bun: '1.4.2' } });

    const patch = getServerExternalPackagesPatch({ transpilePackages: ['@sentry/nextjs'] }, 16, false);

    expect(patch.serverExternalPackages).not.toContain('@sentry/nextjs');
  });

  it('keeps @sentry/nextjs bundled when the build runs on Node.js', () => {
    Object.defineProperty(process, 'versions', { ...originalVersions, value: { ...process.versions, bun: undefined } });

    const patch = getServerExternalPackagesPatch({}, 16, false);

    expect(patch.serverExternalPackages).not.toContain('@sentry/nextjs');
  });
});

describe('externalizeOrchestrionRuntimePackages', () => {
  // An absolute path here breaks every deploy that relocates the output, so it has to stay bare.
  it.each([
    ['@sentry/server-runtime-injection', '@sentry/nextjs/orchestrion-runtime/index'],
    ['@sentry/server-runtime-injection/register', '@sentry/nextjs/orchestrion-runtime/register'],
  ])('externalizes %s as the relocatable bare specifier %s', async (request, expected) => {
    const external = await externalizeOrchestrionRuntimePackages({ request });

    expect(external).toBe(`commonjs ${expected}`);
    expect(isAbsolute(expected)).toBe(false);
  });

  it('does not externalize @sentry/server-utils — it is meant to be bundled', async () => {
    await expect(
      externalizeOrchestrionRuntimePackages({ request: '@sentry/server-utils/orchestrion/config' }),
    ).resolves.toBeUndefined();
  });

  // A `commonjs` external could never load these, so webpack gets to report them instead.
  it('ignores subpaths @sentry/server-runtime-injection does not expose to require()', async () => {
    await expect(
      externalizeOrchestrionRuntimePackages({ request: '@sentry/server-runtime-injection/hook' }),
    ).resolves.toBeUndefined();
    await expect(
      externalizeOrchestrionRuntimePackages({ request: '@sentry/server-runtime-injection/does-not-exist' }),
    ).resolves.toBeUndefined();
  });

  it('ignores unrelated requests so later externals handlers still run', async () => {
    await expect(externalizeOrchestrionRuntimePackages({ request: 'some-other-package' })).resolves.toBeUndefined();
    // Prefix matching must not leak beyond a package-name boundary.
    await expect(
      externalizeOrchestrionRuntimePackages({ request: '@sentry/server-runtime-injection-extras' }),
    ).resolves.toBeUndefined();
    await expect(externalizeOrchestrionRuntimePackages({})).resolves.toBeUndefined();
  });
});

// Exercises the generated artifacts, so it needs the package built — as does this file's import of
// `@sentry/server-runtime-injection`.
describe('orchestrion runtime forwarders (generated)', () => {
  const nodeRequire = createRequire(import.meta.url);
  const forwarderDir = fileURLToPath(new URL('../../build/orchestrion-runtime/', import.meta.url));

  /** Every `@sentry/server-runtime-injection` entrypoint that a `commonjs` external could load. */
  const requireableSubpaths = Object.entries(
    (nodeRequire('@sentry/server-runtime-injection/package.json') as { exports: Record<string, { require?: string }> })
      .exports,
  )
    .filter(([key, conditions]) => key !== './package.json' && conditions.require)
    .map(([key]) => key);

  it.each(requireableSubpaths)('generates a forwarder for %s that re-exports it unchanged', subpath => {
    const request = `@sentry/server-runtime-injection${subpath.slice(1)}`;
    const forwarderFile = `${forwarderDir}${subpath === '.' ? 'index' : subpath.slice(2)}.js`;

    expect(existsSync(forwarderFile)).toBe(true);
    expect(nodeRequire(forwarderFile)).toBe(nodeRequire(request));
  });

  // The emitted specifier must resolve the way it will from a chunk: through the package exports.
  it.each(requireableSubpaths)('exposes the forwarder for %s through the package exports', subpath => {
    const specifier = getOrchestrionForwarderSpecifier(
      `@sentry/server-runtime-injection${subpath.slice(1)}`,
      '@sentry/server-runtime-injection',
    );

    expect(nodeRequire.resolve(specifier)).toBe(`${forwarderDir}${subpath === '.' ? 'index' : subpath.slice(2)}.js`);
  });
});

describe('resolveBuildTimeInstrumentationOption', () => {
  const webpack: BundlerInfo = { isWebpack: true, isTurbopack: false, isTurbopackSupported: true };
  const turbopack: BundlerInfo = { isWebpack: false, isTurbopack: true, isTurbopackSupported: true };

  it('is on by default', () => {
    expect(resolveBuildTimeInstrumentationOption({}, webpack, '15.0.0')).toBe(true);
    expect(resolveBuildTimeInstrumentationOption({}, turbopack, '16.0.0')).toBe(true);
  });

  it.each([webpack, turbopack])('respects an explicit opt-out', bundlerInfo => {
    expect(resolveBuildTimeInstrumentationOption({ buildTimeInstrumentation: false }, bundlerInfo, '16.0.0')).toBe(
      false,
    );
  });

  // Un-externalizing the bundle-safe packages without a transform to instrument them would leave
  // them bundled *and* uninstrumented, so the whole feature has to stay off.
  it('stays off under Turbopack below Next.js 16, where the transform rule cannot run', () => {
    expect(resolveBuildTimeInstrumentationOption({}, turbopack, '15.4.1')).toBe(false);
    expect(resolveBuildTimeInstrumentationOption({}, turbopack, undefined)).toBe(false);
  });

  it('still applies on webpack when the Next.js version is unknown', () => {
    expect(resolveBuildTimeInstrumentationOption({}, webpack, undefined)).toBe(true);
  });

  // Same reasoning as the Turbopack gate: without Sentry's webpack config there is no transform.
  it("stays off on webpack when Sentry's webpack config is disabled", () => {
    expect(resolveBuildTimeInstrumentationOption({ webpack: { disableSentryConfig: true } }, webpack, '15.0.0')).toBe(
      false,
    );
  });
});
