import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

const SERVER_DIR = '.output/server';

const serverCode = readdirSync(SERVER_DIR, { recursive: true, encoding: 'utf8' })
  .filter(file => file.endsWith('.mjs'))
  .map(file => readFileSync(join(SERVER_DIR, file), 'utf8'))
  .join('\n');

test("leaves out Nitro's bridge to the tracing of Cloudflare", () => {
  expect(serverCode).toContain('auto.http.nitro');
  expect(serverCode).not.toContain('enterSpan');
});

test('keeps the exports of `server.ts` in the Worker entry', () => {
  test.skip(!process.env.E2E_SERVER_ENTRY, 'Built without `server.ts`');

  expect(readFileSync(join(SERVER_DIR, 'index.mjs'), 'utf8')).toMatch(/export\s*\{[^}]*\bServerEntryExport\b/);
});
