import {
  DB_CONNECTION_STRING,
  DB_NAMESPACE,
  DB_OPERATION_NAME,
  DB_QUERY_SUMMARY,
  DB_QUERY_TEXT,
  DB_RESPONSE_RETURNED_ROWS,
  DB_SYSTEM_NAME,
  SENTRY_OP,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { DB } from '@sentry/conventions/op';
import { afterAll, describe, expect } from 'vitest';
import { cleanupChildProcesses, createEsmAndCjsTests, describeWithDockerCompose } from '../../../utils/runner';
import { COMMON_DB_ATTRIBUTES, COMMON_SPAN_FIELDS, QUERY_ORIGIN } from './expectations';

describeWithDockerCompose('postgres auto instrumentation', { workingDirectory: [__dirname] }, () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  describe('default', () => {
    const EXPECTED_SPANS = {
      items: expect.arrayContaining([
        expect.objectContaining({ name: 'Test Transaction', is_segment: true }),
        {
          ...COMMON_SPAN_FIELDS,
          attributes: {
            ...COMMON_DB_ATTRIBUTES,
            [DB_SYSTEM_NAME]: { type: 'string', value: 'postgresql' },
            [DB_NAMESPACE]: { type: 'string', value: 'tests' },
            [SENTRY_ORIGIN]: { type: 'string', value: 'manual' },
            [SENTRY_OP]: { type: 'string', value: DB },
          },
          name: 'pg.connect',
          status: 'ok',
        },
        {
          ...COMMON_SPAN_FIELDS,
          attributes: {
            ...COMMON_DB_ATTRIBUTES,
            [DB_SYSTEM_NAME]: { type: 'string', value: 'postgresql' },
            [DB_NAMESPACE]: { type: 'string', value: 'tests' },
            [DB_QUERY_TEXT]: { type: 'string', value: 'INSERT INTO "User" ("email", "name") VALUES ($1, $2)' },
            [SENTRY_ORIGIN]: { type: 'string', value: QUERY_ORIGIN },
            [SENTRY_OP]: { type: 'string', value: DB },
            [DB_QUERY_SUMMARY]: { type: 'string', value: 'INSERT "User"' },
            [DB_OPERATION_NAME]: { type: 'string', value: 'INSERT' },
            [DB_RESPONSE_RETURNED_ROWS]: { type: 'integer', value: 0 },
          },
          name: 'INSERT "User"',
          status: 'ok',
        },
        {
          ...COMMON_SPAN_FIELDS,
          attributes: {
            ...COMMON_DB_ATTRIBUTES,
            [DB_SYSTEM_NAME]: { type: 'string', value: 'postgresql' },
            [DB_NAMESPACE]: { type: 'string', value: 'tests' },
            [DB_QUERY_TEXT]: { type: 'string', value: 'SELECT * FROM "User"' },
            [SENTRY_ORIGIN]: { type: 'string', value: QUERY_ORIGIN },
            [SENTRY_OP]: { type: 'string', value: DB },
            [DB_QUERY_SUMMARY]: { type: 'string', value: 'SELECT "User"' },
            [DB_OPERATION_NAME]: { type: 'string', value: 'SELECT' },
            [DB_RESPONSE_RETURNED_ROWS]: { type: 'integer', value: 1 },
          },
          name: 'SELECT "User"',
          status: 'ok',
        },
        expect.objectContaining({
          attributes: expect.objectContaining({
            [DB_SYSTEM_NAME]: { type: 'string', value: 'postgresql' },
            [DB_NAMESPACE]: { type: 'string', value: 'tests' },
            [DB_QUERY_TEXT]: { type: 'string', value: 'SELECT * FROM "User" WHERE "email" = $1' },
            'db.postgresql.plan': { type: 'string', value: 'select-user-by-email' },
            [SENTRY_ORIGIN]: { type: 'string', value: QUERY_ORIGIN },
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
            [DB_NAMESPACE]: { type: 'string', value: 'tests' },
            [DB_QUERY_TEXT]: { type: 'string', value: 'SELECT * FROM "does_not_exist_table"' },
            [SENTRY_ORIGIN]: { type: 'string', value: QUERY_ORIGIN },
            [SENTRY_OP]: { type: 'string', value: DB },
            [DB_QUERY_SUMMARY]: { type: 'string', value: 'SELECT "does_not_exist_table"' },
            [DB_OPERATION_NAME]: { type: 'string', value: 'SELECT' },
          }),
          name: 'SELECT "does_not_exist_table"',
          status: 'error',
        }),
        {
          ...COMMON_SPAN_FIELDS,
          name: 'CREATE TABLE "User"',
          status: 'ok',
          attributes: {
            ...COMMON_DB_ATTRIBUTES,

            [SENTRY_ORIGIN]: { type: 'string', value: QUERY_ORIGIN },
            [DB_QUERY_TEXT]: {
              type: 'string',
              value:
                'CREATE TABLE "User" ("id" SERIAL NOT NULL,"createdAt" TIMESTAMP(?) NOT NULL DEFAULT CURRENT_TIMESTAMP,"email" TEXT NOT NULL,"name" TEXT,CONSTRAINT "User_pkey" PRIMARY KEY ("id"))',
            },
            [DB_QUERY_SUMMARY]: { type: 'string', value: 'CREATE TABLE "User"' },
            [DB_OPERATION_NAME]: { type: 'string', value: 'CREATE' },
            [DB_RESPONSE_RETURNED_ROWS]: { type: 'integer', value: 0 },
          },
        },
        {
          ...COMMON_SPAN_FIELDS,
          name: 'DROP TABLE "User"',
          status: 'ok',
          attributes: {
            ...COMMON_DB_ATTRIBUTES,

            [SENTRY_ORIGIN]: { type: 'string', value: QUERY_ORIGIN },
            [DB_QUERY_TEXT]: { type: 'string', value: 'DROP TABLE "User"' },
            [DB_QUERY_SUMMARY]: { type: 'string', value: 'DROP TABLE "User"' },
            [DB_OPERATION_NAME]: { type: 'string', value: 'DROP' },
            [DB_RESPONSE_RETURNED_ROWS]: { type: 'integer', value: 0 },
          },
        },
      ]),
    };

    createEsmAndCjsTests(__dirname, 'scenario.mjs', 'instrument.mjs', (createTestRunner, test) => {
      test('should auto-instrument `pg` package', { timeout: 90_000 }, async () => {
        await createTestRunner()
          .expect({
            span: container => {
              expect(container).toMatchObject(EXPECTED_SPANS);
              const dbSpans = container.items.filter(span => span.attributes[SENTRY_OP]?.value === DB);
              expect(dbSpans.map(span => span.name)).toEqual([
                'pg.connect',
                'CREATE TABLE "User"',
                'INSERT "User"',
                'SELECT "User"',
                'SELECT "User"',
                'SELECT "does_not_exist_table"',
                'DROP TABLE "User"',
              ]);
            },
          })
          .start()
          .completed();
      });
    });
  });

  describe('ignoreConnectSpans', () => {
    createEsmAndCjsTests(__dirname, 'scenario.mjs', 'instrument-ignoreConnect.mjs', (createTestRunner, test) => {
      test("doesn't emit connect spans if ignoreConnectSpans is true", { timeout: 90_000 }, async () => {
        await createTestRunner()
          .expect({
            span: container => {
              const dbSpans = container.items.filter(span => span.attributes[SENTRY_OP]?.value === DB);
              expect(dbSpans.map(span => span.name)).toEqual([
                'CREATE TABLE "User"',
                'INSERT "User"',
                'SELECT "User"',
                'SELECT "User"',
                'SELECT "does_not_exist_table"',
                'DROP TABLE "User"',
              ]);
              const spanNames = container.items.map(span => span.name);
              expect(spanNames?.find(name => name?.includes('connect'))).toBeUndefined();
              expect(container).toMatchObject({
                items: expect.arrayContaining([
                  expect.objectContaining({ name: 'Test Transaction', is_segment: true }),
                  {
                    ...COMMON_SPAN_FIELDS,
                    attributes: {
                      ...COMMON_DB_ATTRIBUTES,
                      [DB_SYSTEM_NAME]: { type: 'string', value: 'postgresql' },
                      [DB_NAMESPACE]: { type: 'string', value: 'tests' },
                      [DB_QUERY_TEXT]: {
                        type: 'string',
                        value: 'INSERT INTO "User" ("email", "name") VALUES ($1, $2)',
                      },
                      [SENTRY_ORIGIN]: { type: 'string', value: QUERY_ORIGIN },
                      [SENTRY_OP]: { type: 'string', value: DB },
                      [DB_QUERY_SUMMARY]: { type: 'string', value: 'INSERT "User"' },
                      [DB_OPERATION_NAME]: { type: 'string', value: 'INSERT' },
                      [DB_RESPONSE_RETURNED_ROWS]: { type: 'integer', value: 0 },
                    },
                    name: 'INSERT "User"',
                    status: 'ok',
                  },
                  {
                    ...COMMON_SPAN_FIELDS,
                    attributes: {
                      ...COMMON_DB_ATTRIBUTES,
                      [DB_SYSTEM_NAME]: { type: 'string', value: 'postgresql' },
                      [DB_NAMESPACE]: { type: 'string', value: 'tests' },
                      [DB_QUERY_TEXT]: { type: 'string', value: 'SELECT * FROM "User"' },
                      [SENTRY_ORIGIN]: { type: 'string', value: QUERY_ORIGIN },
                      [SENTRY_OP]: { type: 'string', value: DB },
                      [DB_QUERY_SUMMARY]: { type: 'string', value: 'SELECT "User"' },
                      [DB_OPERATION_NAME]: { type: 'string', value: 'SELECT' },
                      [DB_RESPONSE_RETURNED_ROWS]: { type: 'integer', value: 1 },
                    },
                    name: 'SELECT "User"',
                    status: 'ok',
                  },
                  {
                    ...COMMON_SPAN_FIELDS,
                    name: 'CREATE TABLE "User"',
                    status: 'ok',
                    attributes: {
                      ...COMMON_DB_ATTRIBUTES,

                      [SENTRY_ORIGIN]: { type: 'string', value: QUERY_ORIGIN },
                      [DB_QUERY_TEXT]: {
                        type: 'string',
                        value:
                          'CREATE TABLE "User" ("id" SERIAL NOT NULL,"createdAt" TIMESTAMP(?) NOT NULL DEFAULT CURRENT_TIMESTAMP,"email" TEXT NOT NULL,"name" TEXT,CONSTRAINT "User_pkey" PRIMARY KEY ("id"))',
                      },
                      [DB_QUERY_SUMMARY]: { type: 'string', value: 'CREATE TABLE "User"' },
                      [DB_OPERATION_NAME]: { type: 'string', value: 'CREATE' },
                      [DB_RESPONSE_RETURNED_ROWS]: { type: 'integer', value: 0 },
                    },
                  },
                  {
                    ...COMMON_SPAN_FIELDS,
                    name: 'DROP TABLE "User"',
                    status: 'ok',
                    attributes: {
                      ...COMMON_DB_ATTRIBUTES,

                      [SENTRY_ORIGIN]: { type: 'string', value: QUERY_ORIGIN },
                      [DB_QUERY_TEXT]: { type: 'string', value: 'DROP TABLE "User"' },
                      [DB_QUERY_SUMMARY]: { type: 'string', value: 'DROP TABLE "User"' },
                      [DB_OPERATION_NAME]: { type: 'string', value: 'DROP' },
                      [DB_RESPONSE_RETURNED_ROWS]: { type: 'integer', value: 0 },
                    },
                  },
                ]),
              });
            },
          })
          .start()
          .completed();
      });
    });
  });

  describe('pool', () => {
    const EXPECTED_SPANS = {
      items: expect.arrayContaining([
        expect.objectContaining({ name: 'Test Transaction', is_segment: true }),
        // Pool connect span: no origin is set on connect spans, so it defaults
        // to 'manual', and the connection-string credentials are masked out.
        expect.objectContaining({
          attributes: expect.objectContaining({
            [DB_SYSTEM_NAME]: { type: 'string', value: 'postgresql' },
            [DB_NAMESPACE]: { type: 'string', value: 'tests' },
            [DB_CONNECTION_STRING]: { type: 'string', value: 'postgresql://localhost:5494/tests' },
            [SENTRY_OP]: { type: 'string', value: DB },
            [SENTRY_ORIGIN]: { type: 'string', value: 'manual' },
          }),
          name: 'pg-pool.connect',
          status: 'ok',
        }),
        // Callback-style query (no awaited promise returned to the caller).
        expect.objectContaining({
          attributes: expect.objectContaining({
            [DB_SYSTEM_NAME]: { type: 'string', value: 'postgresql' },
            [DB_NAMESPACE]: { type: 'string', value: 'tests' },
            [DB_QUERY_TEXT]: { type: 'string', value: 'SELECT ? AS foo' },
            [SENTRY_ORIGIN]: { type: 'string', value: QUERY_ORIGIN },
            [SENTRY_OP]: { type: 'string', value: DB },
            [DB_QUERY_SUMMARY]: { type: 'string', value: 'SELECT' },
            [DB_OPERATION_NAME]: { type: 'string', value: 'SELECT' },
          }),
          name: 'SELECT',
          status: 'ok',
        }),
      ]),
    };

    createEsmAndCjsTests(__dirname, 'scenario-pool.mjs', 'instrument.mjs', (createTestRunner, test) => {
      test(
        'auto-instruments `pg.Pool`, masks connection-string credentials, and handles callback-style queries',
        { timeout: 90_000 },
        async () => {
          await createTestRunner().expect({ span: EXPECTED_SPANS }).start().completed();
        },
      );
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

    // No DB needed: the scenario connects to a port where nothing is listening.
    createEsmAndCjsTests(__dirname, 'scenario-connect-error.mjs', 'instrument.mjs', (createTestRunner, test) => {
      test('records an errored connect span when the connection fails', { timeout: 90_000 }, async () => {
        await createTestRunner().expect({ span: EXPECTED_SPANS }).start().completed();
      });
    });
  });

  // A query chained off `connect()` with `.then()` (rather than awaited) must still
  // be parented to the active transaction. Since the instrumentation requires a
  // parent span, the query only produces a span if the trace context survives the
  // connect promise's continuation.
  describe('connect promise continuation', () => {
    const EXPECTED_SPANS = {
      items: expect.arrayContaining([
        expect.objectContaining({ name: 'Test Transaction', is_segment: true }),
        expect.objectContaining({
          attributes: expect.objectContaining({
            [DB_SYSTEM_NAME]: { type: 'string', value: 'postgresql' },
            [DB_NAMESPACE]: { type: 'string', value: 'tests' },
            [DB_QUERY_TEXT]: { type: 'string', value: 'SELECT ? AS connect_then' },
            [SENTRY_ORIGIN]: { type: 'string', value: QUERY_ORIGIN },
            [SENTRY_OP]: { type: 'string', value: DB },
            [DB_QUERY_SUMMARY]: { type: 'string', value: 'SELECT' },
            [DB_OPERATION_NAME]: { type: 'string', value: 'SELECT' },
          }),
          name: 'SELECT',
          status: 'ok',
        }),
      ]),
    };

    createEsmAndCjsTests(__dirname, 'scenario-connect-then.mjs', 'instrument.mjs', (createTestRunner, test) => {
      test('parents a query chained off connect() to the active transaction', { timeout: 90_000 }, async () => {
        await createTestRunner().expect({ span: EXPECTED_SPANS }).start().completed();
      });
    });
  });

  describe('requireParentSpan', () => {
    createEsmAndCjsTests(__dirname, 'scenario-no-parent.mjs', 'instrument.mjs', (createTestRunner, test) => {
      test('does not instrument queries or connects without an active parent span', { timeout: 90_000 }, async () => {
        await createTestRunner()
          .expect({
            span: container => {
              const descriptions = container.items.map(span => span.name);
              // The unparented connect + query must not have produced spans
              expect(container.items.map(span => span.attributes[DB_QUERY_TEXT]?.value)).not.toContain(
                'SELECT ? AS unparented',
              );
              expect(descriptions.find(name => name?.includes('connect'))).toBeUndefined();
              // Only the parented query is instrumented
              expect(container).toMatchObject({
                items: expect.arrayContaining([
                  expect.objectContaining({ name: 'Test Transaction', is_segment: true }),
                  expect.objectContaining({
                    attributes: expect.objectContaining({
                      [DB_SYSTEM_NAME]: { type: 'string', value: 'postgresql' },
                      [DB_NAMESPACE]: { type: 'string', value: 'tests' },
                      [DB_QUERY_TEXT]: { type: 'string', value: 'SELECT ? AS parented' },
                      [SENTRY_ORIGIN]: { type: 'string', value: QUERY_ORIGIN },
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
      });
    });
  });

  // Deno: with a module load hook installed, Deno compiles a native addon (`libpq`) as JavaScript.
  // Bun: the `libpq` addon needs the Node symbol `node::EmitAsyncInit`, which Bun does not provide.
  describe('returned rows', () => {
    const querySpanWithRows = (alias: string, rows: number): unknown =>
      expect.objectContaining({
        attributes: expect.objectContaining({
          [DB_QUERY_TEXT]: { type: 'string', value: expect.stringContaining(`AS ${alias}`) },
          [DB_RESPONSE_RETURNED_ROWS]: { type: 'integer', value: rows },
        }),
        status: 'ok',
      });

    createEsmAndCjsTests(__dirname, 'scenario-returned-rows.mjs', 'instrument.mjs', (createTestRunner, test) => {
      test(
        'records `db.response.returned_rows` for promise, multi-statement, callback, streamed, and write queries',
        { timeout: 90_000 },
        async () => {
          await createTestRunner()
            .expect({
              span: {
                items: expect.arrayContaining([
                  querySpanWithRows('single', 3),
                  querySpanWithRows('multi', 3),
                  querySpanWithRows('callback', 4),
                  querySpanWithRows('streamed', 5),
                  querySpanWithRows('row_listener', 6),
                  querySpanWithRows('write_no_returning', 0),
                  querySpanWithRows('write_returning', 2),
                ]),
              },
            })
            .start()
            .completed();
        },
      );
    });
  });
});
