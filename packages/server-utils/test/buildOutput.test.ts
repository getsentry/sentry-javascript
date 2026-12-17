import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';

const nodeRequire = createRequire(import.meta.url);
const { exports: entries } = nodeRequire('../package.json') as {
  exports: Record<string, string | { import: string; require?: string }>;
};

describe('server-utils build output', () => {
  const dualEntries = Object.entries(entries).flatMap(([subpath, entry]) =>
    typeof entry === 'object' && entry.import && entry.require ? [[subpath, entry.import, entry.require] as const] : [],
  );

  it.each(dualEntries)('%s exposes the same exports in ESM and CommonJS', async (_, esmPath, cjsPath) => {
    const esm = await import(resolve(__dirname, '..', esmPath));
    const cjs = nodeRequire(resolve(__dirname, '..', cjsPath));

    expect(Object.keys(esm).sort()).toEqual(Object.keys(cjs).sort());
  });

  it('keeps AI integrations out of the orchestrion config import graph', async () => {
    const esmDir = resolve(__dirname, '../build/esm');
    const entry = 'orchestrion/config/index.js';
    const { metafile } = await build({
      absWorkingDir: esmDir,
      entryPoints: [entry],
      packages: 'external',
      bundle: true,
      metafile: true,
      write: false,
    });

    // Rolldown omits the source map when the entry only re-exports a chunk.
    const sources = Object.keys(metafile.inputs)
      .filter(file => file !== entry || existsSync(resolve(esmDir, `${file}.map`)))
      .flatMap(file => chunkSources(resolve(esmDir, file)));
    expect(sources).toContainEqual(expect.stringContaining('/src/orchestrion/config/index.ts'));
    expect(sources.filter(source => source.includes('/src/ai/'))).toEqual([]);
  });

  const mastraChunk = resolve(__dirname, '../build/esm/integrations/mastra.js');

  it('exports only the Mastra integration from the chunk targeted by the Cloudflare Vite plugin', async () => {
    const { mastraIntegration } = await import(resolve(__dirname, '../build/esm/index.js'));
    const chunk = await import(mastraChunk);

    expect(Object.values(chunk)).toEqual([mastraIntegration]);
  });

  it('keeps shared helpers out of the Mastra chunk', () => {
    const sources = chunkSources(mastraChunk);

    expect(sources).toContain('../../../src/integrations/mastra.ts');
    expect(sources.filter(source => !/\/src\/(integrations\/mastra[.-]|ai\/mastra\/)/.test(source))).toEqual([]);
  });
});

function chunkSources(chunk: string): string[] {
  const { sources } = JSON.parse(readFileSync(`${chunk}.map`, 'utf8')) as { sources: string[] };
  return sources;
}
