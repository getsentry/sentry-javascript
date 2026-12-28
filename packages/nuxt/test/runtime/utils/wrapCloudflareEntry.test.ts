// @vitest-environment node
import { URL_PATH } from '@sentry/conventions/attributes';
import { HTTP_SERVER } from '@sentry/conventions/op';
import type { Integration } from '@sentry/core';
import { SDK_VERSION } from '@sentry/core';
import { describe, expect, it, vi } from 'vitest';
import {
  wrapNitroCloudflareEntryWithSentry,
  wrapNitroDurableObjectWithSentry,
} from '../../../src/runtime/utils/wrapCloudflareEntry';

vi.mock('@sentry/cloudflare/nitro-entry', () => ({
  wrapNitroCloudflareEntryWithSentry: (optionsCallback: unknown) => ({ optionsCallback }),
  wrapNitroDurableObjectWithSentry: (optionsCallback: unknown) => ({ optionsCallback }),
}));

type ResolveIntegrations = (defaultIntegrations: Integration[]) => Integration[];

type Wrapped = { optionsCallback: (env: unknown) => unknown };

describe('wrapNitroCloudflareEntryWithSentry', () => {
  it('passes the options of the app with the Nuxt SDK metadata to the entry wrapper', () => {
    const wrapped = wrapNitroCloudflareEntryWithSentry(
      env => ({ dsn: (env as { SENTRY_DSN: string }).SENTRY_DSN }),
      {},
    ) as unknown as Wrapped;

    expect(wrapped.optionsCallback({ SENTRY_DSN: 'https://public@dsn.ingest.sentry.io/1337' })).toEqual({
      dsn: 'https://public@dsn.ingest.sentry.io/1337',
      _metadata: {
        optionsSetByUser: ['dsn'],
        sdk: {
          name: 'sentry.javascript.nuxt',
          version: SDK_VERSION,
          packages: [
            { name: 'npm:@sentry/nuxt', version: SDK_VERSION },
            { name: 'npm:@sentry/cloudflare', version: SDK_VERSION },
          ],
        },
      },
      integrations: expect.any(Function),
      ignoreSpans: [],
    });
  });

  it('adds the integration for the tracing channels of Nuxt to the integrations of the app', () => {
    const wrapped = wrapNitroCloudflareEntryWithSentry(
      () => ({ integrations: [{ name: 'AppIntegration' }] }),
      {},
    ) as unknown as Wrapped;

    const { integrations } = wrapped.optionsCallback({}) as { integrations: ResolveIntegrations };

    expect(integrations([{ name: 'Fetch' }]).map(integration => integration.name)).toEqual([
      'Fetch',
      'NuxtTracingChannel',
      'AppIntegration',
    ]);
  });

  it('ignores the server spans of requests to the build output after the `ignoreSpans` of the app', () => {
    const healthCheckFilter = { attributes: { [URL_PATH]: '/health' } };
    const wrapped = wrapNitroCloudflareEntryWithSentry(
      () => ({ ignoreSpans: [healthCheckFilter] }),
      {},
      '/shop/_nuxt/',
    ) as unknown as Wrapped;

    const options = wrapped.optionsCallback({}) as { ignoreSpans: unknown[] };

    expect(options.ignoreSpans).toEqual([
      healthCheckFilter,
      { op: HTTP_SERVER, attributes: { [URL_PATH]: /^\/shop\/_nuxt\// } },
    ]);
  });

  it('does not report the build output filter as an option that the app set', () => {
    const wrapped = wrapNitroCloudflareEntryWithSentry(
      () => ({ dsn: 'https://public@dsn.ingest.sentry.io/1337' }),
      {},
      '/_nuxt/',
    ) as unknown as Wrapped;

    const options = wrapped.optionsCallback({}) as { _metadata: { optionsSetByUser: string[] } };

    expect(options._metadata.optionsSetByUser).toEqual(['dsn']);
  });
});

describe('wrapNitroDurableObjectWithSentry', () => {
  class NitroDurableObject {}

  it('passes the options of the app with the Nuxt SDK metadata to the Durable Object wrapper', () => {
    const { optionsCallback } = wrapNitroDurableObjectWithSentry(
      () => ({ dsn: 'https://public@dsn.ingest.sentry.io/1337' }),
      NitroDurableObject,
    ) as unknown as Wrapped;

    expect(optionsCallback({})).toEqual({
      dsn: 'https://public@dsn.ingest.sentry.io/1337',
      _metadata: {
        optionsSetByUser: ['dsn'],
        sdk: {
          name: 'sentry.javascript.nuxt',
          version: SDK_VERSION,
          packages: [
            { name: 'npm:@sentry/nuxt', version: SDK_VERSION },
            { name: 'npm:@sentry/cloudflare', version: SDK_VERSION },
          ],
        },
      },
      integrations: expect.any(Function),
    });
  });

  it('adds the integration for the tracing channels of Nuxt', () => {
    const { optionsCallback } = wrapNitroDurableObjectWithSentry(() => ({}), NitroDurableObject) as unknown as Wrapped;

    const { integrations } = optionsCallback({}) as { integrations: ResolveIntegrations };

    expect(integrations([{ name: 'Fetch' }]).map(integration => integration.name)).toEqual([
      'Fetch',
      'NuxtTracingChannel',
    ]);
  });
});
