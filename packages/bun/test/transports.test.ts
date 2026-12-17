import * as zlib from 'node:zlib';
import type { EventEnvelope, EventItem } from '@sentry/core';
import { createEnvelope, serializeEnvelope } from '@sentry/core';
import { afterAll, describe, expect, test } from 'bun:test';
import type { BunTransportOptions } from '../src';
import { makeFetchTransport } from '../src';

const zstdDecompressSync = (zlib as unknown as { zstdDecompressSync: (body: Uint8Array) => Buffer }).zstdDecompressSync;

function makeEnvelope(message: string): EventEnvelope {
  return createEnvelope<EventEnvelope>({ event_id: 'aa3ff046696b4bc6b609ce6d28fde9e2', sent_at: '123' }, [
    [{ type: 'event' }, { event_id: 'aa3ff046696b4bc6b609ce6d28fde9e2', message }] as EventItem,
  ]);
}

const SMALL_ENVELOPE = makeEnvelope('small');
const LARGE_ENVELOPE = makeEnvelope('x'.repeat(2000));

let received: { encoding: string | null; body: string } | undefined;

const server = Bun.serve({
  port: 0,
  async fetch(request) {
    const encoding = request.headers.get('content-encoding');
    const raw = new Uint8Array(await request.arrayBuffer());
    const body = encoding === 'zstd' ? zstdDecompressSync(raw) : encoding === 'gzip' ? zlib.gunzipSync(raw) : raw;
    received = { encoding, body: new TextDecoder().decode(body) };
    return new Response('{}');
  },
});

afterAll(() => {
  server.stop(true);
});

async function send(
  envelope: EventEnvelope,
  options: Partial<BunTransportOptions> = {},
): Promise<{ encoding: string | null; body: string }> {
  received = undefined;
  await makeFetchTransport({
    url: `http://localhost:${server.port}/`,
    recordDroppedEvent: () => undefined,
    ...options,
  }).send(envelope);
  return received!;
}

describe('makeFetchTransport', () => {
  test('does not compress envelopes of 1KB or less', async () => {
    expect(await send(SMALL_ENVELOPE)).toEqual({ encoding: null, body: serializeEnvelope(SMALL_ENVELOPE) as string });
  });

  test('compresses envelopes larger than 1KB with zstd', async () => {
    expect(await send(LARGE_ENVELOPE)).toEqual({ encoding: 'zstd', body: serializeEnvelope(LARGE_ENVELOPE) as string });
  });

  test('uses gzip when `compression` is gzip', async () => {
    expect((await send(LARGE_ENVELOPE, { compression: 'gzip' })).encoding).toBe('gzip');
  });

  test('does not compress when `compression` is false', async () => {
    expect((await send(LARGE_ENVELOPE, { compression: false })).encoding).toBeNull();
  });

  test('does not compress when a tunnel is set', async () => {
    expect((await send(LARGE_ENVELOPE, { tunnel: 'https://example.com/tunnel' })).encoding).toBeNull();
  });

  test('uses `compression` when a tunnel is set', async () => {
    const { encoding } = await send(LARGE_ENVELOPE, { tunnel: 'https://example.com/tunnel', compression: 'zstd' });

    expect(encoding).toBe('zstd');
  });
});
