import { AsyncLocalStorage } from 'node:async_hooks';
import { setCurrentClient } from '@sentry/core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { wrapVoidPageAssetTags } from '../../../src/integrations/void/pageTrace';
import { getDefaultTestClientOptions, TestClient } from '../../mocks/client';

const PRERENDER_STORE = Symbol.for('void.prerenderContext.v1');
const CSS = '<link rel="stylesheet" href="/page.css">';
const prerenderStore = new AsyncLocalStorage<boolean>();

// The E2E app cannot run behind the cache of the Void platform.
describe('wrapVoidPageAssetTags with the platform cache', () => {
  beforeAll(() => {
    vi.stubGlobal(PRERENDER_STORE, prerenderStore);
    const client = new TestClient(getDefaultTestClientOptions({ dsn: 'https://public@dsn.ingest.sentry.io/1337' }));
    setCurrentClient(client);
    client.init();
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  const getCss = async (headers: Record<string, string>): Promise<string> => {
    const getAssetTags = wrapVoidPageAssetTags(async (_request: unknown) => ({ css: CSS }), true);
    return ((await getAssetTags(new Request('https://example.com/', { headers }))) as { css: string }).css;
  };

  it('adds no trace to a page that the platform can cache', async () => {
    expect(await getCss({})).toBe(CSS);
  });

  it.each(['cookie', 'authorization'])('adds the trace when the request has the %s header', async header => {
    expect(await getCss({ [header]: 'value' })).toMatch(/^<meta name="sentry-trace" content="[^"]+"\/>.*page\.css">$/);
  });

  it('adds no trace to a page that Void renders in the build', async () => {
    expect(await prerenderStore.run(true, () => getCss({ cookie: 'value' }))).toBe(CSS);
  });
});
