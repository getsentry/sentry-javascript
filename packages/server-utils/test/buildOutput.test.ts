import { createRequire } from 'node:module';
import { resolve } from 'node:path';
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

  it('exports the Mastra integration from the chunk targeted by the Cloudflare Vite plugin', async () => {
    const { mastraIntegration } = await import(resolve(__dirname, '../build/esm/index.js'));
    const chunk = await import(resolve(__dirname, '../build/esm/integrations/mastra.js'));

    expect(Object.values(chunk)).toContain(mastraIntegration);
  });
});
