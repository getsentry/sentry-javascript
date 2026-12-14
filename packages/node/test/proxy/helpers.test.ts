import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { json, req, toBuffer } from '../../src/proxy/helpers';

describe('toBuffer', () => {
  it('concatenates all chunks of a stream', async () => {
    const stream = Readable.from([Buffer.from('{"event_id":'), Buffer.from('"aa3ff046"}')]);

    const buffer = await toBuffer(stream);

    expect(buffer.toString('utf8')).toBe('{"event_id":"aa3ff046"}');
  });

  it('returns an empty buffer for an empty stream', async () => {
    const buffer = await toBuffer(Readable.from([]));

    expect(buffer).toEqual(Buffer.alloc(0));
  });
});

describe('json', () => {
  it('parses a JSON body split across chunks', async () => {
    const stream = Readable.from([Buffer.from('{"status":'), Buffer.from('"ok","count":2}')]);

    await expect(json(stream)).resolves.toEqual({ status: 'ok', count: 2 });
  });

  it('adds the raw input to the error message for invalid JSON', async () => {
    const stream = Readable.from([Buffer.from('<html>Bad Gateway</html>')]);

    await expect(json(stream)).rejects.toThrow(/\(input: <html>Bad Gateway<\/html>\)$/);
  });
});

describe('req', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeEach(async () => {
    server = http.createServer((request, response) => {
      response.writeHead(201, { 'x-request-path': request.url });
      response.end();
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });

  it('resolves with the response for a string URL', async () => {
    const response = await req(`${baseUrl}/api/42/envelope/?sentry_key=abc`);

    expect(response.statusCode).toBe(201);
    expect(response.headers['x-request-path']).toBe('/api/42/envelope/?sentry_key=abc');
  });

  it('resolves with the response for a URL object', async () => {
    const response = await req(new URL('/health', baseUrl), { method: 'HEAD' });

    expect(response.statusCode).toBe(201);
    expect(response.headers['x-request-path']).toBe('/health');
  });

  it('uses TLS for https: URLs', async () => {
    const httpsUrl = baseUrl.replace('http:', 'https:');

    await expect(req(httpsUrl)).rejects.toMatchObject({ code: 'EPROTO' });
  });
});
