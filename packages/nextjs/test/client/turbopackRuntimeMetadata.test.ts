import type { Event } from '@sentry/core';
import { createTransport, GLOBAL_OBJ, thirdPartyErrorFilterIntegration } from '@sentry/core';
import { BrowserClient, defaultStackParser } from '@sentry/react';
import { afterEach, describe, expect, it } from 'vitest';
import { tagTurbopackRuntime } from '../../src/client/turbopackRuntimeMetadata';

const CHUNKS = 'https://example.com/_next/static/chunks';
const FIRST_PARTY = { '_sentryBundlerPluginAppKey:my-app': true };
const THIRD_PARTY = { '_sentryBundlerPluginAppKey:other-app': true };

async function isTaggedAsThirdParty(filenames: string[]): Promise<boolean> {
  const client = new BrowserClient({
    dsn: 'https://public@dsn.ingest.sentry.io/1337',
    stackParser: defaultStackParser,
    transport: options => createTransport(options, () => Promise.resolve({})),
    integrations: [
      thirdPartyErrorFilterIntegration({
        filterKeys: ['my-app'],
        behaviour: 'apply-tag-if-contains-third-party-frames',
      }),
    ],
  });
  client.init();

  const processed = new Promise<Event>(resolve => client.on('beforeSendEvent', resolve));
  client.captureEvent({
    exception: {
      values: [{ stacktrace: { frames: filenames.map(filename => ({ filename, lineno: 1, colno: 1 })) } }],
    },
  });

  return (await processed).tags?.third_party_code === true;
}

describe('tagTurbopackRuntime', () => {
  afterEach(() => {
    delete GLOBAL_OBJ._sentryModuleMetadata;
  });

  it.each([
    {
      browser: 'Chrome',
      stack: (module: string, runtime: string) =>
        `Error\n    at module evaluation (${module}:19:80045)\n    at I (${runtime}:2:6628)\n    at ${runtime}:2:9872`,
    },
    {
      browser: 'Firefox and Safari',
      stack: (module: string, runtime: string) =>
        `@${module}:19:80045\nI@${runtime}:2:6629\nregisterChunk/<@${runtime}:2:9873\n`,
    },
  ])('makes the runtime first-party in $browser', async ({ browser, stack }) => {
    const module = `${CHUNKS}/${browser.length}-module.js`;
    const runtime = `${CHUNKS}/turbopack-${browser.length}_5df4vs6w4n.js?dpl=dpl_8Kq2`;
    GLOBAL_OBJ._sentryModuleMetadata = { [stack(module, runtime)]: FIRST_PARTY };

    expect(await isTaggedAsThirdParty([module, runtime])).toBe(true);

    tagTurbopackRuntime();

    expect(await isTaggedAsThirdParty([module, runtime])).toBe(false);
  });

  it('finds the runtime of builds with immutable assets', async () => {
    const chunks = 'https://example.com/_next/static/immutable/chunks';
    const runtime = `${chunks}/turbopack-42jbqs5mov9pj.js`;
    GLOBAL_OBJ._sentryModuleMetadata = { [`Error\n    at ${chunks}/d.js:1:1\n    at ${runtime}:1:1`]: FIRST_PARTY };

    tagTurbopackRuntime();

    expect(await isTaggedAsThirdParty([runtime])).toBe(false);
  });

  it('gives each runtime the metadata of the modules it evaluated', async () => {
    const ownRuntime = `${CHUNKS}/turbopack-own.js`;
    const foreignRuntime = 'https://widget.example.org/_next/static/chunks/turbopack-foreign.js';
    GLOBAL_OBJ._sentryModuleMetadata = {
      [`Error\n    at https://widget.example.org/_next/static/chunks/a.js:1:1\n    at ${foreignRuntime}:1:1`]:
        THIRD_PARTY,
      [`Error\n    at ${CHUNKS}/b.js:1:1\n    at ${ownRuntime}:1:1`]: FIRST_PARTY,
    };

    tagTurbopackRuntime();

    expect(await isTaggedAsThirdParty([ownRuntime])).toBe(false);
    expect(await isTaggedAsThirdParty([foreignRuntime])).toBe(true);
  });

  it('gives the runtime the metadata of all modules it evaluated', async () => {
    const runtime = `${CHUNKS}/turbopack-shared.js`;
    GLOBAL_OBJ._sentryModuleMetadata = {
      [`Error\n    at ${CHUNKS}/prebuilt-dependency.js:1:1\n    at ${runtime}:1:1`]: THIRD_PARTY,
      [`Error\n    at ${CHUNKS}/app.js:1:1\n    at ${runtime}:1:1`]: FIRST_PARTY,
    };

    tagTurbopackRuntime();

    expect(await isTaggedAsThirdParty([runtime])).toBe(false);
  });

  it('does not tag other scripts that are part of the stack', async () => {
    const module = `${CHUNKS}/c.js`;
    const runtime = `${CHUNKS}/turbopack-loaded-by-script.js`;
    const loader = 'https://tags.example.org/loader.js';
    GLOBAL_OBJ._sentryModuleMetadata = {
      [`Error\n    at ${module}:1:1\n    at ${runtime}:1:1\n    at ${loader}:1:1`]: FIRST_PARTY,
    };

    tagTurbopackRuntime();

    expect(await isTaggedAsThirdParty([module, runtime])).toBe(false);
    expect(await isTaggedAsThirdParty([module, runtime, loader])).toBe(true);
  });

  it('does nothing without module metadata', () => {
    tagTurbopackRuntime();

    expect(GLOBAL_OBJ._sentryModuleMetadata).toBeUndefined();
  });
});
