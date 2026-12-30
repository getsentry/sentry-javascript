import type * as FsModule from 'fs';
import * as os from 'os';
import * as path from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupportedSvelteKitAdapters } from '../../src/vite/detectAdapter';
import {
  getAdapterOutputDir,
  getHooksFileName,
  getRuntimeOutputDir,
  loadSvelteConfig,
} from '../../src/vite/svelteConfig';

let existsFile: any;

describe('loadSvelteConfig', () => {
  vi.mock('fs', async importOriginal => {
    const actual = await importOriginal<typeof FsModule>();
    return {
      ...actual,
      existsSync: () => existsFile,
    };
  });

  vi.mock(`${process.cwd()}/svelte.config.js`, () => {
    return {
      default: {
        kit: {
          adapter: {},
        },
      },
    };
  });

  // url apparently doesn't exist in the test environment, therefore we mock it:
  vi.mock('url', () => {
    return {
      pathToFileURL: (path: string) => {
        return {
          href: path,
        };
      },
    };
  });

  beforeEach(() => {
    existsFile = true;
    vi.clearAllMocks();
  });

  it('returns the svelte config', async () => {
    const config = await loadSvelteConfig();
    expect(config).toStrictEqual({
      kit: {
        adapter: {},
      },
    });
  });

  it('returns an empty object if svelte.config.js does not exist', async () => {
    existsFile = false;

    const config = await loadSvelteConfig();
    expect(config).toStrictEqual({});
  });
});

describe('getAdapterOutputDir', () => {
  const mockedAdapter = {
    name: 'mocked-adapter',
    adapt(builder: any) {
      builder.writeClient('customBuildDir');
    },
  };

  it('returns the output directory of the Node adapter', async () => {
    const outputDir = await getAdapterOutputDir({ adapter: mockedAdapter }, 'node');
    expect(outputDir).toEqual('customBuildDir');
  });

  it.each([false, true])(
    "doesn't let the Node adapter delete the real output directory (absolute paths: %s)",
    async absolutePaths => {
      const actualFs = await vi.importActual<typeof FsModule>('fs');
      const originalCwd = process.cwd();
      const projectDir = actualFs.mkdtempSync(path.join(os.tmpdir(), 'sentry-sveltekit-test-'));
      actualFs.mkdirSync(path.join(projectDir, 'customOut'));
      actualFs.writeFileSync(path.join(projectDir, 'customOut', 'index.js'), '');

      // Like `@sveltejs/adapter-node` v6, which removes its output dir itself instead of via `builder.rimraf`
      const nodeAdapter = {
        name: '@sveltejs/adapter-node',
        async adapt(builder: any) {
          const out = absolutePaths ? path.resolve('customOut') : 'customOut';
          actualFs.rmSync(out, { force: true, recursive: true });
          builder.writeClient(`${out}/client${builder.config.paths.base}`);
        },
      };

      process.chdir(projectDir);
      try {
        const outputDir = await getAdapterOutputDir({ adapter: nodeAdapter }, 'node');

        expect(outputDir).toEqual('customOut');
        expect(process.cwd()).toEqual(actualFs.realpathSync(projectDir));
        expect(actualFs.readdirSync(path.join(projectDir, 'customOut'))).toEqual(['index.js']);
      } finally {
        process.chdir(originalCwd);
        actualFs.rmSync(projectDir, { force: true, recursive: true });
      }
    },
  );

  it('preserves absolute output paths outside the sandbox', async () => {
    const absoluteOutput = path.resolve('custom-output');
    const nodeAdapter = {
      name: '@sveltejs/adapter-node',
      adapt(builder: any) {
        builder.writeClient(`${absoluteOutput}/client`);
      },
    };

    expect(await getAdapterOutputDir({ adapter: nodeAdapter }, 'node')).toEqual(absoluteOutput);
  });

  it.each([
    { out: '../dist', kitVersion: '3.6.0', viteRoot: '.', expected: '../dist', expectedRuntime: 'dist' },
    { out: 'build', kitVersion: '3.6.0', viteRoot: 'app', expected: 'app/build', expectedRuntime: 'build' },
    { out: 'build', kitVersion: '3.5.0', viteRoot: 'app', expected: 'build', expectedRuntime: 'build' },
  ])(
    'maps the Node adapter output dir back to the app (out: $out, Kit $kitVersion, Vite root: $viteRoot)',
    async ({ out, kitVersion, viteRoot, expected, expectedRuntime }) => {
      const actualFs = await vi.importActual<typeof FsModule>('fs');
      const originalCwd = process.cwd();
      // A `client` folder in the app path must not cut the output dir short
      const projectDir = actualFs.realpathSync(actualFs.mkdtempSync(path.join(os.tmpdir(), 'client-')));
      actualFs.mkdirSync(path.join(projectDir, 'node_modules', '@sveltejs', 'kit'), { recursive: true });
      actualFs.writeFileSync(
        path.join(projectDir, 'node_modules', '@sveltejs', 'kit', 'package.json'),
        JSON.stringify({ name: '@sveltejs/kit', version: kitVersion }),
      );

      // Like `@sveltejs/adapter-node` 6.0.8
      const nodeAdapter = {
        name: '@sveltejs/adapter-node',
        adapt(builder: any) {
          builder.writeClient(`${path.resolve(builder.root ?? '', out)}/client`);
        },
      };

      process.chdir(projectDir);
      try {
        const outputDir = await getAdapterOutputDir(
          { adapter: nodeAdapter },
          'node',
          path.resolve(projectDir, viteRoot),
        );

        expect(outputDir).toEqual(expected);
        expect(getRuntimeOutputDir(outputDir, 'node', path.resolve(projectDir, viteRoot))).toEqual(expectedRuntime);
      } finally {
        process.chdir(originalCwd);
        actualFs.rmSync(projectDir, { force: true, recursive: true });
      }
    },
  );

  it('returns the output directory of the Cloudflare adapter', async () => {
    const outputDir = await getAdapterOutputDir({ outDir: 'customOutDir' }, 'cloudflare');
    expect(outputDir).toEqual('customOutDir/cloudflare');
  });

  it.each(['vercel', 'auto', 'other'] as SupportedSvelteKitAdapters[])(
    'returns the config.kit.outdir directory for adapter-%s',
    async adapter => {
      const outputDir = await getAdapterOutputDir({ outDir: 'customOutDir' }, adapter);
      expect(outputDir).toEqual('customOutDir/output');
    },
  );

  it('falls back to the default out dir for all other adapters if outdir is not specified in the config', async () => {
    const outputDir = await getAdapterOutputDir({}, 'vercel');
    expect(outputDir).toEqual('.svelte-kit/output');
  });
});

describe('getHooksFileName', () => {
  it('returns the default hooks file name if no custom hooks file is specified', () => {
    const hooksFileName = getHooksFileName({}, 'server');
    expect(hooksFileName).toEqual('src/hooks.server');
  });

  it('returns the custom hooks file name if specified in the config', () => {
    const hooksFileName = getHooksFileName({ files: { hooks: { server: 'serverhooks' } } }, 'server');
    expect(hooksFileName).toEqual('serverhooks');
  });
});
