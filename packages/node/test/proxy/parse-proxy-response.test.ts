import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { parseProxyResponse } from '../../src/proxy/parse-proxy-response';

describe('parseProxyResponse', () => {
  it('parses the status line and headers', async () => {
    const socket = new PassThrough();
    socket.write('HTTP/1.1 200 Connection Established\r\nProxy-Agent: Squid/6.6\r\nVia:   1.1 proxy\r\n\r\n');

    const { connect } = await parseProxyResponse(socket);

    expect(connect).toEqual({
      statusCode: 200,
      statusText: 'Connection Established',
      headers: { 'proxy-agent': 'Squid/6.6', via: '1.1 proxy' },
    });
  });

  it('keeps colons in header values', async () => {
    const socket = new PassThrough();
    socket.write('HTTP/1.1 200 OK\r\nX-Forwarded-For: [2001:db8::1]:3128\r\n\r\n');

    const { connect } = await parseProxyResponse(socket);

    expect(connect.headers).toEqual({ 'x-forwarded-for': '[2001:db8::1]:3128' });
  });

  it('waits for the end of the headers across chunks', async () => {
    const socket = new PassThrough();
    const result = parseProxyResponse(socket);

    socket.write('HTTP/1.1 407 Proxy Authentication Required\r\n');
    await new Promise(resolve => setImmediate(resolve));
    socket.write('Proxy-Authenticate: Basic realm="corp"\r\n\r\n');
    const { connect } = await result;

    expect(connect).toEqual({
      statusCode: 407,
      statusText: 'Proxy Authentication Required',
      headers: { 'proxy-authenticate': 'Basic realm="corp"' },
    });
  });

  it('returns all received bytes, including data after the headers', async () => {
    const raw = 'HTTP/1.1 403 Forbidden\r\nContent-Length: 6\r\n\r\ndenied';
    const socket = new PassThrough();
    socket.write(raw);

    const { buffered } = await parseProxyResponse(socket);

    expect(buffered.toString('ascii')).toBe(raw);
  });

  it('collects a repeated header into an array', async () => {
    const socket = new PassThrough();
    socket.write('HTTP/1.1 200 OK\r\nSet-Cookie: a=1\r\nSet-Cookie: b=2\r\nSet-Cookie: c=3\r\n\r\n');

    const { connect } = await parseProxyResponse(socket);

    expect(connect.headers).toEqual({ 'set-cookie': ['a=1', 'b=2', 'c=3'] });
  });

  it('uses status code 0 when the status line has no code', async () => {
    const socket = new PassThrough();
    socket.write('HTTP/1.1\r\n\r\n');

    const { connect } = await parseProxyResponse(socket);

    expect(connect).toEqual({ statusCode: 0, statusText: '', headers: {} });
  });

  it('rejects and destroys the socket when the status line is empty', async () => {
    const socket = new PassThrough();
    socket.write('\r\n\r\n');

    await expect(parseProxyResponse(socket)).rejects.toThrow('No header received from proxy CONNECT response');
    expect(socket.destroyed).toBe(true);
  });

  it('rejects and destroys the socket for a header without a colon', async () => {
    const socket = new PassThrough();
    socket.write('HTTP/1.1 200 OK\r\nnot-a-header\r\n\r\n');

    await expect(parseProxyResponse(socket)).rejects.toThrow(
      'Invalid header from proxy CONNECT response: "not-a-header"',
    );
    expect(socket.destroyed).toBe(true);
  });

  it('rejects when the socket ends before the headers are complete', async () => {
    const socket = new PassThrough();
    socket.end('HTTP/1.1 200 OK\r\n');

    await expect(parseProxyResponse(socket)).rejects.toThrow(
      'Proxy connection ended before receiving CONNECT response',
    );
  });

  it('rejects with the socket error', async () => {
    const socket = new PassThrough();
    const result = parseProxyResponse(socket);
    const error = new Error('read ECONNRESET');

    socket.destroy(error);

    await expect(result).rejects.toBe(error);
  });

  it('removes its listeners after it resolves', async () => {
    const socket = new PassThrough();
    socket.write('HTTP/1.1 200 OK\r\n\r\n');

    await parseProxyResponse(socket);

    expect(socket.listenerCount('end')).toBe(0);
    expect(socket.listenerCount('error')).toBe(0);
    expect(socket.listenerCount('readable')).toBe(0);
  });
});
