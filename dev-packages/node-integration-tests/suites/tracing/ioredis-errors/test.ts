import { DB_QUERY_TEXT, SENTRY_STATUS_MESSAGE } from '@sentry/conventions/attributes';
import { afterAll, describe, expect } from 'vitest';
import { supports } from '../../../utils';
import { cleanupChildProcesses, createEsmAndCjsTests } from '../../../utils/runner';

describe('ioredis errors', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  // ioredis 4 has other files and another code structure, so other transforms apply to it.
  describe.each([
    ['ioredis 5', {}],
    ['ioredis 4', { ioredis: '4.31.0' }],
  ])('%s', (_version, additionalDependencies) => {
    createEsmAndCjsTests(
      __dirname,
      'scenario.mjs',
      'instrument.mjs',
      (createTestRunner, test) => {
        test('does not report errors that the user handles', async () => {
          // An event for one of the errors arrives before the spans and fails the test.
          await createTestRunner()
            .expect({
              span: container => {
                const failedSpans = container.items
                  .filter(item => item.status === 'error')
                  .map(item => [
                    item.attributes[DB_QUERY_TEXT]?.value ?? item.name,
                    item.attributes[SENTRY_STATUS_MESSAGE]?.value,
                  ]);

                expect(failedSpans).toEqual([
                  ['incr queued-key', 'ERR cannot increment queued-key'],
                  ['incr callback-key', 'ERR cannot increment callback-key'],
                  ['incr pipeline-key', 'ERR cannot increment pipeline-key'],
                  ['connect', 'Redis is already connecting/connected'],
                  ['incr closed-key', 'Connection is closed.'],
                  ['incr closed-promise-key', 'Connection is closed.'],
                ]);
              },
            })
            .start()
            .completed();
        });
      },
      { additionalDependencies },
    );

    createEsmAndCjsTests(
      __dirname,
      'scenario-cluster.mjs',
      'instrument.mjs',
      (createTestRunner, test) => {
        test('uses the final result of a command that a cluster redirects', async () => {
          await createTestRunner()
            .expect({
              span: container => {
                const commands = container.items
                  .filter(item => item.attributes[DB_QUERY_TEXT]?.value?.toString().startsWith('get '))
                  .map(item => [item.attributes[DB_QUERY_TEXT]?.value, item.status]);

                expect(commands).toEqual([
                  ['get failed-key', 'error'],
                  ['get moved-key', 'ok'],
                ]);
              },
            })
            .start()
            .completed();
        });
      },
      { additionalDependencies },
    );

    createEsmAndCjsTests(
      __dirname,
      'scenario-unhandled.mjs',
      'instrument.mjs',
      (createTestRunner, test) => {
        // Before 1.5, Bun runs `unhandledRejection` handlers without an async context.
        test.runIf(supports({ bunMin: '1.5.0' }))(
          'reports an error that nobody handles with the user of the request that sent the command',
          async () => {
            const runner = createTestRunner()
              .ignore('span')
              .expect({
                event: {
                  user: { id: 'visiting-user' },
                  exception: { values: [{ value: 'ERR cannot increment visits' }] },
                },
              })
              .start();

            await runner.makeRequest('get', '/profile', { headers: { 'x-user-id': 'connecting-user' } });
            await runner.makeRequest('post', '/visits', { headers: { 'x-user-id': 'visiting-user' } });
            await runner.completed();
          },
        );
      },
      { additionalDependencies },
    );
  });

  createEsmAndCjsTests(__dirname, 'scenario-script.mjs', 'instrument.mjs', (createTestRunner, test) => {
    test('ignores the error of a script that ioredis sends again', async () => {
      await createTestRunner()
        .expect({
          span: container => {
            const scripts = container.items
              .filter(item => item.attributes[DB_QUERY_TEXT]?.value?.toString().startsWith('evalsha '))
              .map(item => [item.status, item.attributes[SENTRY_STATUS_MESSAGE]?.value]);

            expect(scripts).toEqual([
              ['ok', undefined],
              ['ok', undefined],
              ['ok', undefined],
              ['error', 'NOSCRIPT No matching script'],
            ]);
          },
        })
        .start()
        .completed();
    });
  });
});
