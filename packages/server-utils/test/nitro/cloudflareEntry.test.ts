import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rollup, type RollupLog } from 'rollup';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { wrapNitroCloudflareEntryPlugin } from '../../src/nitro/cloudflareEntry';

const wrapperModule = 'sentry-entry-wrappers';

describe('wrapNitroCloudflareEntryPlugin', () => {
  let dir: string;
  let entry: string;
  let optionsFile: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sentry-nitro-cloudflare-'));
    // Like the entry of Nitro, without a file extension.
    entry = join(dir, 'entry');
    optionsFile = join(dir, 'sentry.cloudflare.config.mjs');
    writeFileSync(optionsFile, "export default () => ({ dsn: 'https://public@dsn.ingest.sentry.io/1337' });\n");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('wraps the default export and `$DurableObject` with the runtime wrappers and keeps the other exports', async () => {
    writeFileSync(
      `${entry}.mjs`,
      "export default { fetch: () => 'response' };\nexport class $DurableObject {}\nexport const other = 'value';\n",
    );

    const bundle = await rollup({
      input: entry,
      plugins: [
        wrapNitroCloudflareEntryPlugin({ entry, optionsFile, wrapperModule, entryWrapperArgument: '/shop/_nuxt/' }),
        {
          name: 'wrapper-stub',
          resolveId: source => (source === wrapperModule ? '\0wrapper-stub' : null),
          load: id =>
            id === '\0wrapper-stub'
              ? [
                  'export function wrapNitroCloudflareEntryWithSentry(optionsCallback, handler, argument) {',
                  '  return { optionsCallback, handler, argument };',
                  '}',
                  'export function wrapNitroDurableObjectWithSentry(optionsCallback, DurableObjectClass) {',
                  '  return { optionsCallback, DurableObjectClass };',
                  '}',
                ].join('\n')
              : null,
        },
      ],
    });
    const { output } = await bundle.generate({ format: 'cjs', exports: 'named' });
    const exports: Record<string, any> = {};
    // oxlint-disable-next-line typescript/no-implied-eval -- runs the generated bundle
    new Function('exports', output[0].code)(exports);

    expect(output[0].exports).toEqual(['$DurableObject', 'default', 'other']);
    expect(exports.default.handler.fetch()).toBe('response');
    expect(exports.default.optionsCallback()).toEqual({ dsn: 'https://public@dsn.ingest.sentry.io/1337' });
    expect(exports.default.argument).toBe('/shop/_nuxt/');
    expect(exports.$DurableObject.DurableObjectClass.name).toBe('$DurableObject');
    expect(exports.$DurableObject.optionsCallback).toBe(exports.default.optionsCallback);
    expect(exports.other).toBe('value');
  });

  it('does not import `wrapNitroDurableObjectWithSentry` for an entry without `$DurableObject`', async () => {
    writeFileSync(`${entry}.mjs`, 'export default {};\n');

    const bundle = await rollup({
      input: entry,
      plugins: [
        wrapNitroCloudflareEntryPlugin({ entry, optionsFile, wrapperModule }),
        {
          name: 'wrapper-external',
          resolveId: source => (source === wrapperModule ? { id: source, external: true } : null),
        },
      ],
    });
    const { output } = await bundle.generate({ format: 'es' });

    expect(output[0].code).toContain('wrapNitroCloudflareEntryWithSentry(');
    expect(output[0].code).not.toContain('wrapNitroDurableObjectWithSentry');
  });

  it('wraps an entry that another plugin resolves first, as the Vite builder of Nitro 3 does', async () => {
    // The export list of the `cloudflare-module` entry of Nitro 3.
    writeFileSync(
      `${entry}.mjs`,
      [
        'class $DurableObject {}',
        "const cloudflare_module_default = { fetch: () => 'response' };",
        'export { $DurableObject, cloudflare_module_default as default };',
      ].join('\n'),
    );

    const bundle = await rollup({
      input: entry,
      plugins: [
        {
          name: 'resolve-like-vite',
          // Vite resolves a file with a query, and loads it from the path without the query.
          resolveId: (source, importer) =>
            source === entry && !importer
              ? `${entry}.mjs`
              : source.endsWith('?sentry-cloudflare-original')
                ? source
                : null,
          load: id =>
            id.endsWith('?sentry-cloudflare-original') ? readFileSync(id.slice(0, id.indexOf('?')), 'utf8') : null,
        },
        wrapNitroCloudflareEntryPlugin({ entry, optionsFile, wrapperModule }),
        {
          name: 'wrapper-stub',
          resolveId: source => (source === wrapperModule ? '\0wrapper-stub' : null),
          load: id =>
            id === '\0wrapper-stub'
              ? [
                  'export function wrapNitroCloudflareEntryWithSentry(optionsCallback, handler) {',
                  '  return { optionsCallback, handler };',
                  '}',
                  'export function wrapNitroDurableObjectWithSentry(optionsCallback, DurableObjectClass) {',
                  '  return { optionsCallback, DurableObjectClass };',
                  '}',
                ].join('\n')
              : null,
        },
      ],
    });
    const { output } = await bundle.generate({ format: 'cjs', exports: 'named' });
    const exports: Record<string, any> = {};
    // oxlint-disable-next-line typescript/no-implied-eval -- runs the generated bundle
    new Function('exports', output[0].code)(exports);

    expect(output[0].exports).toEqual(['$DurableObject', 'default']);
    expect(exports.default.handler.fetch()).toBe('response');
    expect(exports.default.optionsCallback()).toEqual({ dsn: 'https://public@dsn.ingest.sentry.io/1337' });
    expect(exports.$DurableObject.DurableObjectClass.name).toBe('$DurableObject');
  });

  it('leaves an entry without a default export unwrapped and warns', async () => {
    writeFileSync(`${entry}.mjs`, "addEventListener('fetch', () => {});\n");
    const warnings: RollupLog[] = [];

    const bundle = await rollup({
      input: entry,
      plugins: [wrapNitroCloudflareEntryPlugin({ entry, optionsFile, wrapperModule })],
      onwarn: warning => warnings.push(warning),
    });
    const { output } = await bundle.generate({ format: 'es' });

    expect(output[0].code).not.toContain('wrapNitroCloudflareEntryWithSentry');
    expect(warnings).toEqual([
      expect.objectContaining({ message: expect.stringContaining('The Nitro entry has no default export') }),
    ]);
  });

  it('leaves an entry without a default export unwrapped and warns when another plugin resolves it first', async () => {
    writeFileSync(`${entry}.mjs`, "addEventListener('fetch', () => {});\n");
    const warnings: RollupLog[] = [];

    const bundle = await rollup({
      input: entry,
      plugins: [
        {
          name: 'resolve-like-vite',
          resolveId: (source, importer) => (source === entry && !importer ? `${entry}.mjs` : null),
        },
        wrapNitroCloudflareEntryPlugin({ entry, optionsFile, wrapperModule }),
      ],
      onwarn: warning => warnings.push(warning),
    });
    const { output } = await bundle.generate({ format: 'es' });

    expect(output[0].code).not.toContain('wrapNitroCloudflareEntryWithSentry');
    expect(warnings).toEqual([
      expect.objectContaining({ message: expect.stringContaining('The Nitro entry has no default export') }),
    ]);
  });

  it('leaves other entries unwrapped', async () => {
    const otherEntry = join(dir, 'other.mjs');
    writeFileSync(otherEntry, 'export default {};\n');

    const bundle = await rollup({
      input: otherEntry,
      plugins: [wrapNitroCloudflareEntryPlugin({ entry, optionsFile, wrapperModule })],
    });
    const { output } = await bundle.generate({ format: 'es' });

    expect(output[0].code).not.toContain('wrapNitroCloudflareEntryWithSentry');
  });
});
