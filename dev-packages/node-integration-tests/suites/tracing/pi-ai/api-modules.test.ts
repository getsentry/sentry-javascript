import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SENTRY_INSTRUMENTATIONS } from '@sentry/server-utils/orchestrion/config';
import { describe, expect, it } from 'vitest';

const EXPORTS_STREAM = /^export (?:const|function|async function) stream\b/m;

describe('pi-ai API module instrumentation', () => {
  // The API modules are listed by name, so a module that a newer pi-ai adds gets no span until the
  // list has it. This fails when the installed pi-ai has such a module.
  it('covers every API module of the installed pi-ai that exports `stream`', () => {
    const apiDir = dirname(fileURLToPath(import.meta.resolve('@earendil-works/pi-ai/api/openai-completions')));
    const installed = readdirSync(apiDir)
      .filter(file => file.endsWith('.js') && !file.endsWith('.lazy.js'))
      .filter(file => EXPORTS_STREAM.test(readFileSync(join(apiDir, file), 'utf8')))
      .map(file => `dist/api/${file}`);

    const instrumented = SENTRY_INSTRUMENTATIONS.filter(
      config =>
        config.module.name === '@earendil-works/pi-ai' &&
        'expressionName' in config.functionQuery &&
        config.functionQuery.expressionName === 'stream',
    ).map(config => config.module.filePath);

    expect(installed.length).toBeGreaterThan(0);
    expect(installed.filter(filePath => !instrumented.includes(filePath))).toEqual([]);
  });
});
