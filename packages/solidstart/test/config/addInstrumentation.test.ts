import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import type { Nitro } from 'nitropack';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addDynamicImportEntryFileWrapper,
  addInstrumentationFileToBuild,
  staticHostPresets,
} from '../../src/config/addInstrumentation';
import type { RollupConfig } from '../../src/config/types';

describe('addInstrumentationFileToBuild()', () => {
  let buildDir: string;
  let ssrDir: string;
  let serverDir: string;

  beforeEach(async () => {
    buildDir = await fs.mkdtemp(path.join(tmpdir(), 'sentry-solidstart-'));
    ssrDir = path.join(buildDir, 'build', 'ssr');
    serverDir = path.join(buildDir, 'server');
    await fs.mkdir(ssrDir, { recursive: true });
    await fs.mkdir(serverDir);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(buildDir, { recursive: true, force: true });
  });

  async function closeBuild(preset = 'vercel'): Promise<void> {
    const hooks: Record<string, () => Promise<void>> = {};
    await addInstrumentationFileToBuild({
      hooks: {
        hook(name: string, callback: () => Promise<void>) {
          hooks[name] = callback;
        },
      },
      options: { buildDir, output: { serverDir }, preset },
    } as unknown as Nitro);
    await hooks.close();
  }

  it('copies a preload with an inline release without requiring an assets directory', async () => {
    const preload = 'globalThis.SENTRY_RELEASE = { id: "my-release" };';
    await fs.writeFile(path.join(ssrDir, 'instrument.server.js'), preload);

    await closeBuild();

    expect(await fs.readdir(serverDir)).toEqual(['instrument.server.mjs']);
    expect(await fs.readFile(path.join(serverDir, 'instrument.server.mjs'), 'utf8')).toBe(preload);
  });

  it('warns when the server preload is missing', async () => {
    const warn = vi.spyOn(console, 'warn');

    await closeBuild();

    expect(warn).toHaveBeenCalledWith(
      '[Sentry SolidStart withSentry] Failed to add instrumentation file to build.',
      expect.objectContaining({ code: 'ENOENT' }),
    );
  });

  it.each(staticHostPresets)('skips the server preload for static host %s', async preset => {
    await fs.writeFile(path.join(ssrDir, 'instrument.server.js'), '');

    await closeBuild(preset);

    expect(await fs.readdir(serverDir)).toEqual([]);
  });
});

describe('addAutoInstrumentation()', () => {
  const nitroOptions: Nitro = {
    options: {
      srcDir: 'path/to/srcDir',
      buildDir: '/path/to/buildDir',
      output: {
        serverDir: '/path/to/serverDir',
      },
      preset: 'vercel',
    },
  };

  it('adds the `sentry-wrap-server-entry-with-dynamic-import` rollup plugin to the rollup config', async () => {
    const rollupConfig: RollupConfig = {
      plugins: [],
    };

    await addDynamicImportEntryFileWrapper({
      nitro: nitroOptions,
      rollupConfig,
      sentryPluginOptions: { experimental_entrypointWrappedFunctions: [] },
    });
    expect(
      rollupConfig.plugins.find(plugin => plugin.name === 'sentry-wrap-server-entry-with-dynamic-import'),
    ).toBeTruthy();
  });
});
