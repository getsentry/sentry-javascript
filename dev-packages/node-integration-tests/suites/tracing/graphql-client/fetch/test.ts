import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, describe, expect } from 'vitest';
import { supports } from '../../../../utils';
import { cleanupChildProcesses, createCjsTests } from '../../../../utils/runner';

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
    // Node.js reads the body from `undici:request:bodyChunkSent`, which undici publishes from 7.11 on (Node.js 24.4)
    test.runIf(supports({ min: 24 }))('adds the GraphQL operation to fetch spans of GraphQL endpoints', async () => {
      const [SERVER_URL, closeServer] = await startServer();

      await createRunner()
        .withEnv({ SERVER_URL })
        .expect({
          span: container => {
            const fetchSpans = container.items.filter(item => item.attributes['sentry.op']?.value === 'http.client');
            const attribute = (operationName: string, key: string): unknown =>
              fetchSpans.find(item => item.attributes['graphql.operation.name']?.value === operationName)?.attributes[
                key
              ]?.value;

            expect(fetchSpans).toHaveLength(3);
            expect(attribute('RepoIssues', 'graphql.operation.type')).toBe('query');
            expect(attribute('RepoIssues', 'graphql.document')).toBe(
              'query RepoIssues { repository { issues { totalCount } } }',
            );
            expect(attribute('AddComment', 'graphql.operation.type')).toBe('mutation');
            // The `/rest` request is not to a configured endpoint
            expect(fetchSpans.filter(item => item.attributes['graphql.operation.name'])).toHaveLength(2);
          },
        })
        .start()
        .completed();

      closeServer();
    });
  });
});
