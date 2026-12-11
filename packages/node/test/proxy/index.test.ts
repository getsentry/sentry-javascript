import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ConnectResponse } from '../../src/proxy/parse-proxy-response';
import { HttpsProxyAgent } from '../../src/proxy';
import testServerCerts from '../transports/test-server-certs';

// The test certificate names no host, so trust it as a CA and skip only
// the host name check.
const trustTestCert = { ca: testServerCerts.cert, checkServerIdentity: () => undefined };

type ConnectHandler = (req: http.IncomingMessage, clientSocket: net.Socket, head: Buffer) => void;

const tunnel: ConnectHandler = (req, clientSocket, head) => {
  const url = new URL(`http://${req.url}`);
  const upstream = net.connect(Number(url.port), url.hostname.replace(/^\[|\]$/g, ''), () => {
    clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    upstream.write(head);
    upstream.pipe(clientSocket);
    clientSocket.pipe(upstream);
  });
  upstream.on('error', () => clientSocket.destroy());
  clientSocket.on('error', () => upstream.destroy());
  openSockets.add(upstream);
};

const rejectWith407: ConnectHandler = (_req, clientSocket) => {
  clientSocket.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="corp"\r\n\r\n');
};

let openSockets: Set<net.Socket>;
let servers: Array<http.Server | https.Server>;
let connectRequests: http.IncomingMessage[];
let targetRequests: http.IncomingMessage[];
let connectHandler: ConnectHandler;

async function listen(server: http.Server | https.Server): Promise<number> {
  servers.push(server);
  server.on('connection', socket => openSockets.add(socket));
  server.on('secureConnection', socket => openSockets.add(socket));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as net.AddressInfo).port;
}

function onTargetRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
  targetRequests.push(req);
  res.writeHead(200, { connection: 'close' });
  res.end();
}

function startProxy(server: http.Server | https.Server): Promise<number> {
  server.on('connect', (req: http.IncomingMessage, clientSocket: net.Socket, head: Buffer) => {
    connectRequests.push(req);
    connectHandler(req, clientSocket, head);
  });
  return listen(server);
}

function get(
  url: string,
  options: https.RequestOptions,
): Promise<{ statusCode?: number; headers: http.IncomingHttpHeaders; body: string }> {
  const client = url.startsWith('https:') ? https : http;
  return new Promise((resolve, reject) => {
    client
      .get(url, options, res => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', chunk => (body += chunk));
        res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, body }));
      })
      .on('error', reject);
  });
}

describe('HttpsProxyAgent', () => {
  beforeEach(() => {
    openSockets = new Set();
    servers = [];
    connectRequests = [];
    targetRequests = [];
    connectHandler = tunnel;
  });

  afterEach(async () => {
    for (const socket of openSockets) {
      socket.destroy();
    }
    await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
  });

  describe('constructor', () => {
    it.each([
      { proxy: 'http://proxy.corp.example', port: 80 },
      { proxy: 'https://proxy.corp.example', port: 443 },
      { proxy: 'https://proxy.corp.example:8443', port: 8443 },
    ])('uses port $port for $proxy', ({ proxy, port }) => {
      const agent = new HttpsProxyAgent(proxy);

      expect(agent.connectOpts.port).toBe(port);
    });

    it('removes the brackets from an IPv6 proxy host', () => {
      const agent = new HttpsProxyAgent('http://[2001:db8::1]:3128');

      expect(agent.connectOpts.host).toBe('2001:db8::1');
    });

    it('accepts a URL object', () => {
      const proxy = new URL('http://proxy.corp.example:3128');

      const agent = new HttpsProxyAgent(proxy);

      expect(agent.proxy).toBe(proxy);
      expect(agent.connectOpts.host).toBe('proxy.corp.example');
    });

    it('passes options except headers to the proxy connection', () => {
      const agent = new HttpsProxyAgent('http://proxy.corp.example:3128', {
        headers: { 'X-Team': 'payments' },
        timeout: 5000,
      });

      expect(agent.connectOpts).toEqual({
        ALPNProtocols: ['http/1.1'],
        timeout: 5000,
        host: 'proxy.corp.example',
        port: 3128,
      });
    });
  });

  describe('connect', () => {
    it('tunnels an http request through the proxy', async () => {
      const targetPort = await listen(http.createServer(onTargetRequest));
      const proxyPort = await startProxy(http.createServer());
      const agent = new HttpsProxyAgent(`http://127.0.0.1:${proxyPort}`);

      const response = await get(`http://127.0.0.1:${targetPort}/api/42/envelope/`, { agent });

      expect(response.statusCode).toBe(200);
      expect(targetRequests[0]?.url).toBe('/api/42/envelope/');
      expect(connectRequests).toHaveLength(1);
      expect(connectRequests[0]?.method).toBe('CONNECT');
      expect(connectRequests[0]?.url).toBe(`127.0.0.1:${targetPort}`);
      expect(connectRequests[0]?.headers.host).toBe(`127.0.0.1:${targetPort}`);
    });

    it('upgrades the tunnel to TLS for an https target', async () => {
      const targetPort = await listen(https.createServer(testServerCerts, onTargetRequest));
      const proxyPort = await startProxy(http.createServer());
      const agent = new HttpsProxyAgent(`http://127.0.0.1:${proxyPort}`);

      const response = await get(`https://127.0.0.1:${targetPort}/api/42/envelope/`, {
        agent,
        ...trustTestCert,
      });

      expect(response.statusCode).toBe(200);
      expect(targetRequests[0]?.url).toBe('/api/42/envelope/');
      expect(connectRequests).toHaveLength(1);
    });

    it('connects to an https proxy over TLS', async () => {
      const targetPort = await listen(http.createServer(onTargetRequest));
      const proxyPort = await startProxy(https.createServer(testServerCerts));
      const agent = new HttpsProxyAgent(`https://127.0.0.1:${proxyPort}`, trustTestCert);

      const response = await get(`http://127.0.0.1:${targetPort}/health`, { agent });

      expect(response.statusCode).toBe(200);
      expect(targetRequests[0]?.url).toBe('/health');
      expect(connectRequests).toHaveLength(1);
    });

    it('sends decoded proxy credentials as basic auth', async () => {
      const targetPort = await listen(http.createServer(onTargetRequest));
      const proxyPort = await startProxy(http.createServer());
      const agent = new HttpsProxyAgent(`http://ops%40corp:p%3Ass@127.0.0.1:${proxyPort}`);

      await get(`http://127.0.0.1:${targetPort}/`, { agent });

      expect(connectRequests[0]?.headers['proxy-authorization']).toBe(
        `Basic ${Buffer.from('ops@corp:p:ss').toString('base64')}`,
      );
    });

    it('does not send proxy auth without credentials', async () => {
      const targetPort = await listen(http.createServer(onTargetRequest));
      const proxyPort = await startProxy(http.createServer());
      const agent = new HttpsProxyAgent(`http://127.0.0.1:${proxyPort}`);

      await get(`http://127.0.0.1:${targetPort}/`, { agent });

      expect(connectRequests[0]?.headers['proxy-authorization']).toBeUndefined();
    });

    it('sends custom headers without changing the headers option', async () => {
      const targetPort = await listen(http.createServer(onTargetRequest));
      const proxyPort = await startProxy(http.createServer());
      const headers = { 'X-Team': 'payments' };
      const agent = new HttpsProxyAgent(`http://user:pass@127.0.0.1:${proxyPort}`, { headers });

      await get(`http://127.0.0.1:${targetPort}/`, { agent });

      expect(connectRequests[0]?.headers['x-team']).toBe('payments');
      expect(headers).toEqual({ 'X-Team': 'payments' });
    });

    it('calls a headers function for each CONNECT request', async () => {
      const targetPort = await listen(http.createServer(onTargetRequest));
      const proxyPort = await startProxy(http.createServer());
      let count = 0;
      const agent = new HttpsProxyAgent(`http://127.0.0.1:${proxyPort}`, {
        headers: () => ({ 'X-Request-Count': String(++count) }),
      });

      await get(`http://127.0.0.1:${targetPort}/`, { agent });
      await get(`http://127.0.0.1:${targetPort}/`, { agent });

      expect(connectRequests.map(req => req.headers['x-request-count'])).toEqual(['1', '2']);
    });

    it.each([
      { keepAlive: false, expected: 'close' },
      { keepAlive: true, expected: 'Keep-Alive' },
    ])('sends Proxy-Connection: $expected when keepAlive is $keepAlive', async ({ keepAlive, expected }) => {
      const targetPort = await listen(http.createServer(onTargetRequest));
      const proxyPort = await startProxy(http.createServer());
      const agent = new HttpsProxyAgent(`http://127.0.0.1:${proxyPort}`, { keepAlive });

      await get(`http://127.0.0.1:${targetPort}/`, { agent });
      agent.destroy();

      expect(connectRequests[0]?.headers['proxy-connection']).toBe(expected);
    });

    it('keeps a Proxy-Connection header from the headers option', async () => {
      const targetPort = await listen(http.createServer(onTargetRequest));
      const proxyPort = await startProxy(http.createServer());
      const agent = new HttpsProxyAgent(`http://127.0.0.1:${proxyPort}`, {
        headers: { 'Proxy-Connection': 'Upgrade' },
      });

      await get(`http://127.0.0.1:${targetPort}/`, { agent });

      expect(connectRequests[0]?.headers['proxy-connection']).toBe('Upgrade');
    });

    it('wraps an IPv6 target host in brackets', async () => {
      connectHandler = rejectWith407;
      const proxyPort = await startProxy(http.createServer());
      const agent = new HttpsProxyAgent(`http://127.0.0.1:${proxyPort}`);

      await get('http://[2001:db8::1]:9000/', { agent });

      expect(connectRequests[0]?.url).toBe('[2001:db8::1]:9000');
      expect(connectRequests[0]?.headers.host).toBe('[2001:db8::1]:9000');
    });

    it('emits proxyConnect on the request and the agent', async () => {
      const targetPort = await listen(http.createServer(onTargetRequest));
      const proxyPort = await startProxy(http.createServer());
      const agent = new HttpsProxyAgent(`http://127.0.0.1:${proxyPort}`);
      const agentEvents: Array<[ConnectResponse, http.ClientRequest]> = [];
      const requestEvents: ConnectResponse[] = [];
      agent.on('proxyConnect', (connect: ConnectResponse, req: http.ClientRequest) => agentEvents.push([connect, req]));

      const request = http.get(`http://127.0.0.1:${targetPort}/`, { agent }, res => res.resume());
      request.on('proxyConnect', (connect: ConnectResponse) => requestEvents.push(connect));
      await new Promise(resolve => request.on('close', resolve));

      const expected = { statusCode: 200, statusText: 'Connection Established', headers: {} };
      expect(requestEvents).toEqual([expected]);
      expect(agentEvents).toEqual([[expected, request]]);
    });

    it('returns the proxy error response without sending the request to the proxy', async () => {
      connectHandler = (req, clientSocket) => {
        clientSocket.on('data', () => proxyReceivedData.push(req));
        clientSocket.write(
          'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="corp"\r\n\r\n',
        );
      };
      const proxyReceivedData: http.IncomingMessage[] = [];
      const targetPort = await listen(http.createServer(onTargetRequest));
      const proxyPort = await startProxy(http.createServer());
      const agent = new HttpsProxyAgent(`http://127.0.0.1:${proxyPort}`);

      const response = await get(`http://127.0.0.1:${targetPort}/`, {
        agent,
        headers: { Authorization: 'Bearer secret-token' },
      });

      expect(response.statusCode).toBe(407);
      expect(response.headers['proxy-authenticate']).toBe('Basic realm="corp"');
      expect(proxyReceivedData).toHaveLength(0);
      expect(targetRequests).toHaveLength(0);
    });

    it('rejects when no host is given', async () => {
      const agent = new HttpsProxyAgent('http://proxy.corp.example:3128');

      await expect(agent.connect({} as http.ClientRequest, { secureEndpoint: false, port: 80 })).rejects.toThrow(
        new TypeError('No "host" provided'),
      );
    });
  });
});
