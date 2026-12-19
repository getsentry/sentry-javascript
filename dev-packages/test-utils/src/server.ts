import type { Envelope } from '@sentry/core';
import { parseEnvelope } from '@sentry/core';
import express from 'express';
import { decompressEnvelopeBody } from './envelope-body';
import type { AddressInfo } from 'net';

/**
 * Creates a basic Sentry server that accepts POST to the envelope endpoint
 *
 * This does no checks on the envelope, it just calls the callback if it managed to parse an envelope from the raw POST
 * body data.
 */
export function createBasicSentryServer(onEnvelope: (env: Envelope) => void): Promise<[number, () => void]> {
  const app = express();

  // Express 4 can't inflate zstd, so the route reads and decompresses the body itself.
  app.post('/api/:id/envelope/', (req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      try {
        const env = parseEnvelope(decompressEnvelopeBody(Buffer.concat(chunks), req.headers['content-encoding']));
        onEnvelope(env);
      } catch (e) {
        // eslint-disable-next-line no-console
        console.error(e);
      }

      // Browsers send envelopes cross-origin, as they do to sentry.io, and reject the response without this.
      res.set('Access-Control-Allow-Origin', '*');
      res.status(200).send();
    });
  });

  return new Promise(resolve => {
    const server = app.listen(0, () => {
      const address = server.address() as AddressInfo;
      resolve([
        address.port,
        () => {
          server.close();
        },
      ]);
    });
  });
}

type HeaderAssertCallback = (headers: Record<string, string | string[] | undefined>) => void;

interface TestServer {
  get: (path: string, callback: HeaderAssertCallback, result?: number) => TestServer;
  start: () => Promise<[string, () => void]>;
}

/** Creates a test server that can be used to check headers */
export function createTestServer(): TestServer {
  const gets: Array<[string, HeaderAssertCallback, number]> = [];
  let error: unknown | undefined;

  const server: TestServer = {
    get(path: string, callback: HeaderAssertCallback, result = 200): TestServer {
      gets.push([path, callback, result]);
      return server;
    },
    start: async (): Promise<[string, () => void]> => {
      const app = express();

      for (const [path, callback, result] of gets) {
        app.get(path, (req, res) => {
          try {
            callback(req.headers);
          } catch (e) {
            error = e;
          }

          res.status(result).send();
        });
      }

      return new Promise(resolve => {
        const server = app.listen(0, () => {
          const address = server.address() as AddressInfo;
          resolve([
            `http://localhost:${address.port}`,
            () => {
              server.close();
              if (error) {
                throw error;
              }
            },
          ]);
        });
      });
    },
  };

  return server;
}
