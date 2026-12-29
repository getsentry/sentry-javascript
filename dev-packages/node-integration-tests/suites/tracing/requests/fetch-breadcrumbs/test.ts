import type { Event } from '@sentry/core';
import { createTestServer } from '@sentry-internal/test-utils';
import { describe, expect } from 'vitest';
import { EXPECTED_FETCH_BREADCRUMB_CATEGORY } from '../../../../utils';
import { createEsmAndCjsTests } from '../../../../utils/runner';

describe('outgoing fetch', () => {
  createEsmAndCjsTests(__dirname, 'scenario.mjs', 'instrument.mjs', (createRunner, test) => {
    test('outgoing fetch requests create breadcrumbs', async () => {
      const [SERVER_URL, closeTestServer] = await createTestServer().start();

      await createRunner()
        .withEnv({ SERVER_URL })
        .expect({
          event: {
            breadcrumbs: [
              {
                message: 'manual breadcrumb',
                timestamp: expect.any(Number),
              },
              {
                category: EXPECTED_FETCH_BREADCRUMB_CATEGORY,
                data: {
                  'http.request.method': 'GET',
                  url: `${SERVER_URL}/api/v0`,
                  status_code: 404,
                  ADDED_PATH: '/api/v0',
                },
                timestamp: expect.any(Number),
                type: 'http',
              },
              {
                category: EXPECTED_FETCH_BREADCRUMB_CATEGORY,
                data: {
                  'http.request.method': 'GET',
                  url: `${SERVER_URL}/api/v1`,
                  status_code: 404,
                  ADDED_PATH: '/api/v1',
                },
                timestamp: expect.any(Number),
                type: 'http',
              },
              {
                category: EXPECTED_FETCH_BREADCRUMB_CATEGORY,
                data: {
                  'http.request.method': 'GET',
                  url: `${SERVER_URL}/api/v2`,
                  status_code: 404,
                  ADDED_PATH: '/api/v2',
                },
                timestamp: expect.any(Number),
                type: 'http',
              },
              {
                category: EXPECTED_FETCH_BREADCRUMB_CATEGORY,
                data: {
                  'http.request.method': 'GET',
                  url: `${SERVER_URL}/api/v3`,
                  status_code: 404,
                  ADDED_PATH: '/api/v3',
                },
                timestamp: expect.any(Number),
                type: 'http',
              },
            ],
            exception: {
              values: [
                {
                  type: 'Error',
                  value: 'foo',
                },
              ],
            },
          },
        })
        .start()
        .completed();

      closeTestServer();
    });
  });

  createEsmAndCjsTests(__dirname, 'scenario-connection-reuse.mjs', 'instrument.mjs', (createRunner, test) => {
    test('adds breadcrumbs to the request that called fetch when the connection is reused', async () => {
      const connections: unknown[] = [];
      const expectOwnBreadcrumb = (path: string) => (event: Event) => {
        expect(event.exception?.values?.[0]?.value).toBe(path);
        expect(event.breadcrumbs?.map(breadcrumb => breadcrumb.data?.ADDED_PATH)).toEqual([`/called-by${path}`]);
        connections.push(event.tags?.api_connection);
      };

      await createRunner()
        .ignore('span')
        .expect({ event: expectOwnBreadcrumb('/second') })
        .expect({ event: expectOwnBreadcrumb('/first') })
        .start()
        .completed();

      expect(connections[0]).toMatch(/^\d+$/);
      expect(connections[1]).toBe(connections[0]);
    });
  });
});
