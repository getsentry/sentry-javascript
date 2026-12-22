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
    const hook = vi.fn();
    await addInstrumentationFileToBuild({
      hooks: { hook },
      options: { buildDir, output: { serverDir }, preset },
    } as unknown as Nitro);
    await hook.mock.calls[0][1]();
  }

  it('copies a preload with an inline release without requiring an assets directory', async () => {
    const warn = vi.spyOn(console, 'warn');
    const preload = 'globalThis.SENTRY_RELEASE = { id: "my-release" };';
    await fs.writeFile(path.join(ssrDir, 'instrument.server.js'), preload);

    await closeBuild();

    expect(warn).not.toHaveBeenCalled();
    expect(await fs.readFile(path.join(serverDir, 'instrument.server.mjs'), 'utf8')).toBe(preload);
  });

  it.each(['js', 'mjs'])('copies only the release asset referenced by the preload (.%s)', async extension => {
    const asset = `_sentry-release-injection-file-Q6gYC7bT.${extension}`;
    await fs.writeFile(path.join(ssrDir, 'instrument.server.js'), `import "./assets/${asset}";`);
    await fs.mkdir(path.join(ssrDir, 'assets'));
    await fs.writeFile(path.join(ssrDir, 'assets', asset), 'globalThis.SENTRY_RELEASE = { id: "my-release" };');
    await fs.writeFile(path.join(ssrDir, 'assets', `${asset}.map`), '{}');
    await fs.writeFile(path.join(ssrDir, 'assets', '_sentry-release-injection-file-old.js'), '');

    await closeBuild();

    expect(await fs.readdir(path.join(serverDir, 'assets'))).toEqual([asset]);
  });

  it('warns if the release asset referenced by the preload is missing', async () => {
    const warn = vi.spyOn(console, 'warn');
    await fs.writeFile(
      path.join(ssrDir, 'instrument.server.js'),
      "import'./assets/_sentry-release-injection-file-missing.js';",
    );

    await closeBuild();

    expect(warn).toHaveBeenCalledWith(
      '[Sentry SolidStart withSentry] Failed to copy release injection file.',
      expect.objectContaining({ code: 'ENOENT' }),
    );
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
