import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, describe, expect } from 'vitest';
import { supports } from '../../../../utils';
import { cleanupChildProcesses, createCjsTests } from '../../../../utils/runner';

// undici publishes `undici:request:bodyChunkSent` from 7.11 on (Node.js 24.4)
const [undiciMajor = 0, undiciMinor = 0] = (process.versions.undici ?? '').split('.').map(Number);
const PUBLISHES_BODY_CHUNKS = undiciMajor > 7 || (undiciMajor === 7 && undiciMinor >= 11);

async function startServer(): Promise<[string, () => void]> {
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => res.end('{"data":{}}'));
  });
  await new Promise<void>(resolve => server.listen(0, resolve));
  return [`http://localhost:${(server.address() as AddressInfo).port}`, () => server.close()];
}

describe('graphqlClientIntegration with fetch', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  createCjsTests(__dirname, 'scenario.mjs', 'instrument.mjs', (createRunner, test) => {
    test.runIf(supports({ runtimes: ['node'] }) && PUBLISHES_BODY_CHUNKS)(
      'adds the GraphQL operation to fetch spans of GraphQL endpoints',
      async () => {
        const [SERVER_URL, closeServer] = await startServer();

        await createRunner()
          .withEnv({ SERVER_URL })
          .expect({
            transaction: {
              transaction: 'test_transaction',
              spans: expect.arrayContaining([
                expect.objectContaining({
                  description: `POST ${SERVER_URL}/graphql (query RepoIssues)`,
                  op: 'http.client',
                  data: expect.objectContaining({
                    'graphql.operation.name': 'RepoIssues',
                    'graphql.operation.type': 'query',
                    'graphql.document': 'query RepoIssues { repository { issues { totalCount } } }',
                  }),
                }),
                expect.objectContaining({
                  description: `POST ${SERVER_URL}/graphql (mutation AddComment)`,
                  op: 'http.client',
                  data: expect.objectContaining({
                    'graphql.operation.name': 'AddComment',
                    'graphql.operation.type': 'mutation',
                  }),
                }),
                expect.objectContaining({
                  description: `POST ${SERVER_URL}/rest`,
                  op: 'http.client',
                  data: expect.not.objectContaining({ 'graphql.operation.name': expect.anything() }),
                }),
              ]),
            },
          })
          .start()
          .completed();

        closeServer();
      },
    );
  });
});
