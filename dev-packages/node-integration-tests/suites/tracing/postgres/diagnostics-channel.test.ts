import {
  DB_CONNECTION_STRING,
  DB_NAMESPACE,
  DB_OPERATION_NAME,
  DB_QUERY_SUMMARY,
  DB_QUERY_TEXT,
  DB_SYSTEM_NAME,
  SENTRY_OP,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { DB } from '@sentry/conventions/op';
import { afterAll, describe, expect } from 'vitest';
import { cleanupChildProcesses, createEsmAndCjsTests, describeWithDockerCompose } from '../../../utils/runner';

describeWithDockerCompose(
  'postgres auto instrumentation',
  { workingDirectory: [__dirname, 'docker', 'diagnostics-channel'] },
  () => {
    afterAll(() => {
      cleanupChildProcesses();
    });

    // Orchestrion (diagnostics-channel) coverage via a dedicated instrument file. Produces the same
    // spans as the OTel path did, except the query origin reports the mechanism
    // (`auto.db.postgres`); connect/pool-connect spans stay 'manual' (those spans never set
    // an origin).
    describe('orchestrion (diagnostics-channel)', () => {
      const ORIGIN = 'auto.db.postgres';

      describe('default', () => {
        const EXPECTED_SPANS = {
          items: expect.arrayContaining([
            expect.objectContaining({ name: 'Test Transaction', is_segment: true }),
            expect.objectContaining({
              attributes: expect.objectContaining({
                [DB_SYSTEM_NAME]: { type: 'string', value: 'postgresql' },
                [DB_NAMESPACE]: { type: 'string', value: 'tests' },
                [SENTRY_ORIGIN]: { type: 'string', value: 'manual' },
                [SENTRY_OP]: { type: 'string', value: DB },
              }),
              name: 'pg.connect',
              status: 'ok',
            }),
            expect.objectContaining({
              attributes: expect.objectContaining({
                [DB_SYSTEM_NAME]: { type: 'string', value: 'postgresql' },
                [DB_NAMESPACE]: { type: 'string', value: 'tests' },
                [DB_QUERY_TEXT]: { type: 'string', value: 'INSERT INTO "User" ("email", "name") VALUES ($1, $2)' },
                [SENTRY_ORIGIN]: { type: 'string', value: ORIGIN },
                [SENTRY_OP]: { type: 'string', value: DB },
                [DB_QUERY_SUMMARY]: { type: 'string', value: 'INSERT "User"' },
                [DB_OPERATION_NAME]: { type: 'string', value: 'INSERT' },
              }),
              name: 'INSERT "User"',
              status: 'ok',
            }),
            expect.objectContaining({
              attributes: expect.objectContaining({
                [DB_SYSTEM_NAME]: { type: 'string', value: 'postgresql' },
                [DB_NAMESPACE]: { type: 'string', value: 'tests' },
                [DB_QUERY_TEXT]: { type: 'string', value: 'SELECT * FROM "User" WHERE "email" = $1' },
                'db.postgresql.plan': { type: 'string', value: 'select-user-by-email' },
                [SENTRY_ORIGIN]: { type: 'string', value: ORIGIN },
                [SENTRY_OP]: { type: 'string', value: DB },
                [DB_QUERY_SUMMARY]: { type: 'string', value: 'SELECT "User"' },
                [DB_OPERATION_NAME]: { type: 'string', value: 'SELECT' },
              }),
              name: 'SELECT "User"',
              status: 'ok',
            }),
            expect.objectContaining({
              attributes: expect.objectContaining({
                [DB_SYSTEM_NAME]: { type: 'string', value: 'postgresql' },
                [DB_QUERY_TEXT]: { type: 'string', value: 'SELECT * FROM "does_not_exist_table"' },
                [SENTRY_ORIGIN]: { type: 'string', value: ORIGIN },
                [SENTRY_OP]: { type: 'string', value: DB },
                [DB_QUERY_SUMMARY]: { type: 'string', value: 'SELECT "does_not_exist_table"' },
                [DB_OPERATION_NAME]: { type: 'string', value: 'SELECT' },
              }),
              name: 'SELECT "does_not_exist_table"',
              status: 'error',
            }),
          ]),
        };

        createEsmAndCjsTests(__dirname, 'scenario.mjs', 'instrument-orchestrion.mjs', (createTestRunner, test) => {
          test('auto-instruments `pg` via diagnostics channels', { timeout: 90_000 }, async () => {
            await createTestRunner()
              .withEnv({ POSTGRES_PORT: '5548' })
              .expect({ span: EXPECTED_SPANS })
              .start()
              .completed();
          });
        });
      });

      describe('pool', () => {
        const EXPECTED_SPANS = {
          items: expect.arrayContaining([
            expect.objectContaining({ name: 'Test Transaction', is_segment: true }),
            expect.objectContaining({
              attributes: expect.objectContaining({
                [DB_SYSTEM_NAME]: { type: 'string', value: 'postgresql' },
                [DB_NAMESPACE]: { type: 'string', value: 'tests' },
                [DB_CONNECTION_STRING]: { type: 'string', value: 'postgresql://localhost:5548/tests' },
                [SENTRY_OP]: { type: 'string', value: DB },
                [SENTRY_ORIGIN]: { type: 'string', value: 'manual' },
              }),
              name: 'pg-pool.connect',
              status: 'ok',
            }),
            expect.objectContaining({
              attributes: expect.objectContaining({
                [DB_SYSTEM_NAME]: { type: 'string', value: 'postgresql' },
                [DB_NAMESPACE]: { type: 'string', value: 'tests' },
                [DB_QUERY_TEXT]: { type: 'string', value: 'SELECT ? AS foo' },
                [SENTRY_ORIGIN]: { type: 'string', value: ORIGIN },
                [SENTRY_OP]: { type: 'string', value: DB },
                [DB_QUERY_SUMMARY]: { type: 'string', value: 'SELECT' },
                [DB_OPERATION_NAME]: { type: 'string', value: 'SELECT' },
              }),
              name: 'SELECT',
              status: 'ok',
            }),
          ]),
        };

        createEsmAndCjsTests(__dirname, 'scenario-pool.mjs', 'instrument-orchestrion.mjs', (createTestRunner, test) => {
          test('auto-instruments `pg.Pool` and handles callback-style queries', { timeout: 90_000 }, async () => {
            await createTestRunner()
              .withEnv({ POSTGRES_PORT: '5548' })
              .expect({ span: EXPECTED_SPANS })
              .start()
              .completed();
          });
        });
      });

      describe('connect error', () => {
        const EXPECTED_SPANS = {
          items: expect.arrayContaining([
            expect.objectContaining({ name: 'Test Transaction', is_segment: true }),
            expect.objectContaining({
              attributes: expect.objectContaining({
                [DB_SYSTEM_NAME]: { type: 'string', value: 'postgresql' },
                [DB_NAMESPACE]: { type: 'string', value: 'tests' },
                [SENTRY_OP]: { type: 'string', value: DB },
                [SENTRY_ORIGIN]: { type: 'string', value: 'manual' },
              }),
              name: 'pg.connect',
              status: 'error',
            }),
          ]),
        };

        createEsmAndCjsTests(
          __dirname,
          'scenario-connect-error.mjs',
          'instrument-orchestrion.mjs',
          (createTestRunner, test) => {
            test('records an errored connect span when the connection fails', { timeout: 90_000 }, async () => {
              await createTestRunner()
                .withEnv({ POSTGRES_PORT: '5548' })
                .expect({ span: EXPECTED_SPANS })
                .start()
                .completed();
            });
          },
        );
      });

      describe('requireParentSpan', () => {
        createEsmAndCjsTests(
          __dirname,
          'scenario-no-parent.mjs',
          'instrument-orchestrion.mjs',
          (createTestRunner, test) => {
            test(
              'does not instrument queries or connects without an active parent span',
              { timeout: 90_000 },
              async () => {
                await createTestRunner()
                  .withEnv({ POSTGRES_PORT: '5548' })
                  .expect({
                    span: container => {
                      const descriptions = container.items.map(span => span.name);
                      expect(container.items.map(span => span.attributes[DB_QUERY_TEXT]?.value)).not.toContain(
                        'SELECT ? AS unparented',
                      );
                      expect(descriptions.find(name => name?.includes('connect'))).toBeUndefined();
                      expect(container).toMatchObject({
                        items: expect.arrayContaining([
                          expect.objectContaining({ name: 'Test Transaction', is_segment: true }),
                          expect.objectContaining({
                            attributes: expect.objectContaining({
                              [DB_SYSTEM_NAME]: { type: 'string', value: 'postgresql' },
                              [DB_QUERY_TEXT]: { type: 'string', value: 'SELECT ? AS parented' },
                              [SENTRY_ORIGIN]: { type: 'string', value: ORIGIN },
                              [SENTRY_OP]: { type: 'string', value: DB },
                              [DB_QUERY_SUMMARY]: { type: 'string', value: 'SELECT' },
                              [DB_OPERATION_NAME]: { type: 'string', value: 'SELECT' },
                            }),
                            name: 'SELECT',
                            status: 'ok',
                          }),
                        ]),
                      });
                    },
                  })
                  .start()
                  .completed();
              },
            );
          },
        );
      });

      describe('ignoreConnectSpans', () => {
        createEsmAndCjsTests(
          __dirname,
          'scenario.mjs',
          'instrument-orchestrion-ignoreConnect.mjs',
          (createTestRunner, test) => {
            test(
              "doesn't emit connect spans if ignoreConnectSpans is true (orchestrion)",
              { timeout: 90_000 },
              async () => {
                await createTestRunner()
                  .withEnv({ POSTGRES_PORT: '5548' })
                  .expect({
                    span: container => {
                      const spanNames = container.items.map(span => span.name);
                      // No `pg.connect` / `pg-pool.connect` spans were produced.
                      expect(spanNames?.find(name => name?.includes('connect'))).toBeUndefined();
                      // ...but the query spans are still instrumented via orchestrion.
                      expect(container).toMatchObject({
                        items: expect.arrayContaining([
                          expect.objectContaining({ name: 'Test Transaction', is_segment: true }),
                          expect.objectContaining({
                            attributes: expect.objectContaining({
                              [DB_SYSTEM_NAME]: { type: 'string', value: 'postgresql' },
                              [DB_NAMESPACE]: { type: 'string', value: 'tests' },
                              [DB_QUERY_TEXT]: {
                                type: 'string',
                                value: 'INSERT INTO "User" ("email", "name") VALUES ($1, $2)',
                              },
                              [SENTRY_ORIGIN]: { type: 'string', value: ORIGIN },
                              [SENTRY_OP]: { type: 'string', value: DB },
                              [DB_QUERY_SUMMARY]: { type: 'string', value: 'INSERT "User"' },
                              [DB_OPERATION_NAME]: { type: 'string', value: 'INSERT' },
                            }),
                            name: 'INSERT "User"',
                            status: 'ok',
                          }),
                          expect.objectContaining({
                            attributes: expect.objectContaining({
                              [DB_SYSTEM_NAME]: { type: 'string', value: 'postgresql' },
                              [DB_NAMESPACE]: { type: 'string', value: 'tests' },
                              [DB_QUERY_TEXT]: { type: 'string', value: 'SELECT * FROM "User"' },
                              [SENTRY_ORIGIN]: { type: 'string', value: ORIGIN },
                              [SENTRY_OP]: { type: 'string', value: DB },
                              [DB_QUERY_SUMMARY]: { type: 'string', value: 'SELECT "User"' },
                              [DB_OPERATION_NAME]: { type: 'string', value: 'SELECT' },
                            }),
                            name: 'SELECT "User"',
                            status: 'ok',
                          }),
                        ]),
                      });
                    },
                  })
                  .start()
                  .completed();
              },
            );
          },
        );
      });
    });
  },
);
