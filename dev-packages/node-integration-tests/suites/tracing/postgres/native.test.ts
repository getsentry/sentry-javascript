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
  SERVER_ADDRESS,
} from '@sentry/conventions/attributes';
import { DB } from '@sentry/conventions/op';
import { afterAll, describe, expect } from 'vitest';
import { supports } from '../../../utils';
import { cleanupChildProcesses, createEsmAndCjsTests, describeWithDockerCompose } from '../../../utils/runner';
import { COMMON_DB_ATTRIBUTES, COMMON_SPAN_FIELDS, QUERY_ORIGIN } from './expectations';

describeWithDockerCompose(
  'postgres auto instrumentation',
  { workingDirectory: [__dirname, 'docker', 'native'] },
  () => {
    afterAll(() => {
      cleanupChildProcesses();
    });

    describe.runIf(supports({ max: 25, runtimes: ['node'] }))('pg-native', () => {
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
              [SERVER_ADDRESS]: { type: 'string', value: '127.0.0.1' },
              [DB_CONNECTION_STRING]: {
                type: 'string',
                value: expect.stringMatching(/^postgresql:\/\/127\.0\.0\.1:\d+\/tests$/),
              },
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
              [DB_QUERY_TEXT]: { type: 'string', value: 'INSERT INTO "NativeUser" ("email", "name") VALUES ($1, $2)' },
              [SENTRY_ORIGIN]: { type: 'string', value: QUERY_ORIGIN },
              [SENTRY_OP]: { type: 'string', value: DB },
              [DB_QUERY_SUMMARY]: { type: 'string', value: 'INSERT "NativeUser"' },
              [DB_OPERATION_NAME]: { type: 'string', value: 'INSERT' },
              [DB_RESPONSE_RETURNED_ROWS]: { type: 'integer', value: 0 },
              [SERVER_ADDRESS]: { type: 'string', value: '127.0.0.1' },
              [DB_CONNECTION_STRING]: {
                type: 'string',
                value: expect.stringMatching(/^postgresql:\/\/127\.0\.0\.1:\d+\/tests$/),
              },
            },
            name: 'INSERT "NativeUser"',
            status: 'ok',
          },
          {
            ...COMMON_SPAN_FIELDS,
            attributes: {
              ...COMMON_DB_ATTRIBUTES,
              [DB_SYSTEM_NAME]: { type: 'string', value: 'postgresql' },
              [DB_NAMESPACE]: { type: 'string', value: 'tests' },
              [DB_QUERY_TEXT]: { type: 'string', value: 'SELECT * FROM "NativeUser"' },
              [SENTRY_ORIGIN]: { type: 'string', value: QUERY_ORIGIN },
              [SENTRY_OP]: { type: 'string', value: DB },
              [DB_QUERY_SUMMARY]: { type: 'string', value: 'SELECT "NativeUser"' },
              [DB_OPERATION_NAME]: { type: 'string', value: 'SELECT' },
              [DB_RESPONSE_RETURNED_ROWS]: { type: 'integer', value: 1 },
              [SERVER_ADDRESS]: { type: 'string', value: '127.0.0.1' },
              [DB_CONNECTION_STRING]: {
                type: 'string',
                value: expect.stringMatching(/^postgresql:\/\/127\.0\.0\.1:\d+\/tests$/),
              },
            },
            name: 'SELECT "NativeUser"',
            status: 'ok',
          },
          {
            ...COMMON_SPAN_FIELDS,
            name: 'CREATE TABLE "NativeUser"',
            status: 'ok',
            attributes: {
              ...COMMON_DB_ATTRIBUTES,
              [SERVER_ADDRESS]: { type: 'string', value: '127.0.0.1' },
              [DB_CONNECTION_STRING]: {
                type: 'string',
                value: expect.stringMatching(/^postgresql:\/\/127\.0\.0\.1:\d+\/tests$/),
              },
              [SENTRY_ORIGIN]: { type: 'string', value: QUERY_ORIGIN },
              [DB_QUERY_TEXT]: {
                type: 'string',
                value:
                  'CREATE TABLE "NativeUser" ("id" SERIAL NOT NULL,"createdAt" TIMESTAMP(?) NOT NULL DEFAULT CURRENT_TIMESTAMP,"email" TEXT NOT NULL,"name" TEXT,CONSTRAINT "User_pkey" PRIMARY KEY ("id"))',
              },
              [DB_QUERY_SUMMARY]: { type: 'string', value: 'CREATE TABLE "NativeUser"' },
              [DB_OPERATION_NAME]: { type: 'string', value: 'CREATE' },
              [DB_RESPONSE_RETURNED_ROWS]: { type: 'integer', value: 0 },
            },
          },
          {
            ...COMMON_SPAN_FIELDS,
            name: 'DROP TABLE "NativeUser"',
            status: 'ok',
            attributes: {
              ...COMMON_DB_ATTRIBUTES,
              [SERVER_ADDRESS]: { type: 'string', value: '127.0.0.1' },
              [DB_CONNECTION_STRING]: {
                type: 'string',
                value: expect.stringMatching(/^postgresql:\/\/127\.0\.0\.1:\d+\/tests$/),
              },
              [SENTRY_ORIGIN]: { type: 'string', value: QUERY_ORIGIN },
              [DB_QUERY_TEXT]: { type: 'string', value: 'DROP TABLE "NativeUser"' },
              [DB_QUERY_SUMMARY]: { type: 'string', value: 'DROP TABLE "NativeUser"' },
              [DB_OPERATION_NAME]: { type: 'string', value: 'DROP' },
              [DB_RESPONSE_RETURNED_ROWS]: { type: 'integer', value: 0 },
            },
          },
        ]),
      };

      createEsmAndCjsTests(
        __dirname,
        'scenario-native.mjs',
        'instrument.mjs',
        (createTestRunner, test) => {
          test('should auto-instrument `pg-native` package', { timeout: 120_000 }, async () => {
            await createTestRunner()
              .withEnv({ POSTGRES_PORT: '5549' })
              .expect({
                span: container => {
                  expect(container).toMatchObject(EXPECTED_SPANS);
                  const dbSpans = container.items.filter(span => span.attributes[SENTRY_OP]?.value === DB);
                  expect(dbSpans.map(span => span.name)).toEqual([
                    'pg.connect',
                    'CREATE TABLE "NativeUser"',
                    'INSERT "NativeUser"',
                    'SELECT "NativeUser"',
                    'DROP TABLE "NativeUser"',
                  ]);
                },
              })
              .start()
              .completed();
          });
        },
        { additionalDependencies: { 'pg-native': '3.7.0', pg: '8.20.0' } },
      );
    });
  },
);
