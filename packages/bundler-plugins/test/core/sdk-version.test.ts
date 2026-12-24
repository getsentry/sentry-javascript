import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createSdkVersionCheck } from '../../src/core/sdk-version';
import { LIB_VERSION } from '../../src/core/version';
import type { PluginContextLike } from '../../src/rewriter';

const ID = '/app/src/main.ts';

let packagesDir: string;

beforeAll(() => {
  packagesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentry-sdk-versions-'));
});

afterAll(() => {
  fs.rmSync(packagesDir, { recursive: true, force: true });
});

/** A plugin context that resolves the `package.json` of each SDK package to a file with `content`. */
function withPackageJson(content: string): PluginContextLike {
  return {
    resolve: async source => {
      const id = path.join(packagesDir, source);
      fs.mkdirSync(path.dirname(id), { recursive: true });
      fs.writeFileSync(id, content);
      return { id };
    },
  };
}

function withVersion(version: string): PluginContextLike {
  return withPackageJson(JSON.stringify({ version }));
}

describe('createSdkVersionCheck', () => {
  it('compares with the version of this package by default', async () => {
    const warn = vi.fn();
    const check = createSdkVersionCheck({ warn });
    expect(await check('@sentry/vue', 'vueRouter', 'Vue Router', ID, withVersion(LIB_VERSION))).toBeUndefined();
    expect(await check('@sentry/vue', 'vueRouter', 'Vue Router', ID, withVersion('1.0.0'))).toBe(
      `@sentry/vue 1.0.0 is older than the Sentry bundler plugin ${LIB_VERSION}`,
    );
  });

  it('matches the version of @sentry/react in this repository', () => {
    const { version } = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../react/package.json'), 'utf8'));
    expect(LIB_VERSION).toBe(version);
  });

  it.each([
    ['11.30.0', '11.30.0'],
    ['11.30.0+build.5', '11.30.0'],
    ['11.30.1', '11.30.0'],
    ['11.31.0', '11.30.9'],
    ['12.0.0', '11.30.0'],
    ['12.0.0-alpha.1', '11.30.0'],
    ['11.30.0', '11.30.0-beta.1'],
    ['11.30.0-beta.1', '11.30.0-beta.1'],
    ['11.30.0-beta.10', '11.30.0-beta.2'],
    ['11.30.0-beta.0', '11.30.0-alpha.3'],
  ])('accepts SDK %s with plugin %s', async (sdkVersion, pluginVersion) => {
    const warn = vi.fn();
    const check = createSdkVersionCheck({ warn }, pluginVersion);
    expect(await check('@sentry/react', 'reactRouter', 'React Router', ID, withVersion(sdkVersion))).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ['11.29.9', '11.30.0'],
    ['11.9.0', '11.30.0'],
    ['10.60.0', '11.0.0'],
    ['11.30.0-beta.1', '11.30.0'],
    ['11.30.0-beta.2', '11.30.0-beta.10'],
    ['11.30.0-alpha.9', '11.30.0-beta.0'],
  ])('warns about SDK %s with plugin %s', async (sdkVersion, pluginVersion) => {
    const warn = vi.fn();
    const check = createSdkVersionCheck({ warn }, pluginVersion);
    expect(await check('@sentry/react', 'reactRouter', 'React Router', ID, withVersion(sdkVersion))).toBe(
      `@sentry/react ${sdkVersion} is older than the Sentry bundler plugin ${pluginVersion}`,
    );
    expect(warn).toHaveBeenCalledWith(
      `@sentry/react ${sdkVersion} is older than the Sentry bundler plugin ${pluginVersion}, so React Router was not instrumented. ` +
        `Update @sentry/react to ${pluginVersion}, or set autoInstrument: { reactRouter: false }.`,
    );
  });

  it('warns once for each SDK package', async () => {
    const warn = vi.fn();
    const check = createSdkVersionCheck({ warn }, '11.30.0');
    const plugin = withVersion('11.20.0');
    for (const id of ['/app/a.ts', '/app/b.ts']) {
      expect(await check('@sentry/react', 'reactRouter', 'React Router', id, plugin)).toBeDefined();
      expect(await check('@sentry/vue', 'vueRouter', 'Vue Router', id, plugin)).toBeDefined();
    }
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('@sentry/react 11.20.0 is older'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('@sentry/vue 11.20.0 is older'));
  });

  it('resolves the package from the module', async () => {
    const resolve = vi.fn(withVersion('11.30.0').resolve);
    const check = createSdkVersionCheck({ warn: vi.fn() }, '11.30.0');
    await check('@sentry/react', 'reactRouter', 'React Router', ID, { resolve });
    expect(resolve).toHaveBeenCalledWith('@sentry/react/package.json', ID);
  });

  it.each<[string, PluginContextLike | undefined, string]>([
    ['without a plugin context', undefined, '@sentry/react does not resolve'],
    ['without a resolver', {}, '@sentry/react does not resolve'],
    ['with a package that is not installed', { resolve: async () => null }, '@sentry/react does not resolve'],
    [
      'with a resolver that fails',
      { resolve: () => Promise.reject(new Error('resolver failed')) },
      '@sentry/react does not resolve',
    ],
    [
      'with a file that does not exist',
      { resolve: async () => ({ id: '/missing/package.json' }) },
      'the version of @sentry/react is unknown',
    ],
    ['with a file that is not JSON', withPackageJson('nope'), 'the version of @sentry/react is unknown'],
    ['without a version', withPackageJson('{}'), 'the version of @sentry/react is unknown'],
    ['with an invalid version', withVersion('latest'), 'the version of @sentry/react is unknown'],
  ])('gives the reason and does not warn %s', async (_name, plugin, reason) => {
    const warn = vi.fn();
    const check = createSdkVersionCheck({ warn }, '11.30.0');
    expect(await check('@sentry/react', 'reactRouter', 'React Router', ID, plugin)).toBe(reason);
    expect(warn).not.toHaveBeenCalled();
  });
});
