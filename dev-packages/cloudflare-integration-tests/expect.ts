import type { Contexts, Envelope, Event, SdkInfo } from '@sentry/core';
import { SDK_VERSION } from '@sentry/core';
import { expect, inject } from 'vitest';

export const UUID_MATCHER = expect.stringMatching(/^[\da-f]{32}$/);
export const SHORT_UUID_MATCHER = expect.stringMatching(/^[\da-f]{16}$/);
export const ISO_DATE_MATCHER = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

function dropUndefinedKeys<T extends Record<string, unknown>>(obj: T): T {
  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined) {
      // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
      delete obj[key];
    }
  }
  return obj;
}

function getSdk(sdk: 'cloudflare' | 'hono'): SdkInfo {
  return {
    integrations: expect.any(Array),
    name: `sentry.javascript.${sdk}`,
    packages: [
      {
        name: `npm:@sentry/${sdk}`,
        version: SDK_VERSION,
      },
      ...(sdk === 'hono' ? [{ name: 'npm:@sentry/cloudflare', version: SDK_VERSION }] : []),
    ],
    version: SDK_VERSION,
  };
}

function defaultContexts(eventContexts: Contexts = {}): Contexts {
  return dropUndefinedKeys({
    trace: {
      trace_id: UUID_MATCHER,
      span_id: SHORT_UUID_MATCHER,
      parent_span_id: SHORT_UUID_MATCHER,
    },
    cloud_resource: { 'cloud.provider': 'cloudflare' },
    culture: { timezone: expect.any(String) },
    // The Vite plugin sets the compatibility date of the Worker as the runtime version.
    runtime: { name: 'cloudflare', version: inject('setup') === 'wrangler' ? '2025-06-17' : '2026-08-04' },
    ...eventContexts,
  });
}

export function expectedEvent(event: Event, { sdk }: { sdk: 'cloudflare' | 'hono' }): Event {
  return dropUndefinedKeys({
    event_id: UUID_MATCHER,
    timestamp: expect.any(Number),
    environment: 'production',
    platform: 'javascript',
    sdk: getSdk(sdk),
    user: { ip_address: '127.0.0.1' },
    ...event,
    contexts: defaultContexts(event.contexts),
  });
}

export function eventEnvelope(
  event: Event,
  {
    includeSamplingFields = false,
    includeSampleRand = false,
    includeTransaction = true,
    sdk = 'cloudflare',
  }: {
    includeSamplingFields?: boolean;
    includeSampleRand?: boolean;
    includeTransaction?: boolean;
    sdk?: 'cloudflare' | 'hono';
  } = {},
): Envelope {
  return [
    {
      event_id: UUID_MATCHER,
      sent_at: ISO_DATE_MATCHER,
      sdk: { name: `sentry.javascript.${sdk}`, version: SDK_VERSION },
      trace: {
        environment: event.environment || 'production',
        public_key: 'public',
        trace_id: UUID_MATCHER,
        ...(includeSamplingFields && { sample_rate: expect.any(String), sampled: expect.any(String) }),
        ...(includeSampleRand && { sample_rand: expect.stringMatching(/^[01](\.\d+)?$/) }),
        // A new (head-of-trace) TwP trace does not stamp a local transaction in its DSC; the DSC is
        // resolved from the scope. Continued traces still carry the upstream transaction.
        ...(includeTransaction && { transaction: expect.any(String) }),
      },
    },
    [[{ type: 'event' }, expectedEvent(event, { sdk })]],
  ];
}
