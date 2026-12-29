import { DB_RESPONSE_RETURNED_ROWS } from '@sentry/conventions/attributes';
import { DB } from '@sentry/conventions/op';
import { afterAll, describe, expect } from 'vitest';
import { supports } from '../../../utils';
import { cleanupChildProcesses, createEsmAndCjsTests, describeWithDockerCompose } from '../../../utils/runner';

describeWithDockerCompose('mysql2 auto instrumentation', { workingDirectory: [__dirname] }, () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  // With orchestrion injection enabled (`INJECT_ORCHESTRION`), the diagnostics-channel integration
  // records the spans instead of the OTel patcher, so they carry a different `sentry.origin`.
  const ORIGIN = 'auto.db.mysql2';

  const EXPECTED_TRANSACTION = {
    transaction: 'Test Transaction',
    spans: expect.arrayContaining([
      expect.objectContaining({
        description: 'SELECT ? + ? AS solution',
        op: DB,
        origin: ORIGIN,
        data: expect.objectContaining({
          'db.system.name': 'mysql',
          'db.query.text': 'SELECT ? + ? AS solution',
          [DB_RESPONSE_RETURNED_ROWS]: 1,
          'server.address': 'localhost',
          'server.port': 3306,
          'db.user': 'root',
        }),
      }),
      // bind values are left as `?` placeholders in `db.statement` (not inlined)
      expect.objectContaining({
        description: 'SELECT ? as a, ? as b, NOW() as c',
        op: DB,
        origin: ORIGIN,
        data: expect.objectContaining({
          'db.system.name': 'mysql',
          'db.query.text': 'SELECT ? as a, ? as b, NOW() as c',
          [DB_RESPONSE_RETURNED_ROWS]: 1,
          'server.address': 'localhost',
          'server.port': 3306,
          'db.user': 'root',
        }),
      }),
      // a single non-array bind value is also left as a `?` placeholder in `db.statement`
      expect.objectContaining({
        description: 'SELECT ? AS scalar_value',
        op: DB,
        origin: ORIGIN,
        data: expect.objectContaining({
          'db.system.name': 'mysql',
          'db.query.text': 'SELECT ? AS scalar_value',
          [DB_RESPONSE_RETURNED_ROWS]: 1,
        }),
      }),
      // `execute` is instrumented the same way as `query`
      expect.objectContaining({
        description: 'SELECT ? AS answer',
        op: DB,
        origin: ORIGIN,
        data: expect.objectContaining({
          'db.system.name': 'mysql',
          'db.query.text': 'SELECT ? AS answer',
          [DB_RESPONSE_RETURNED_ROWS]: 1,
        }),
      }),
      // a failing query produces a span with an error status
      expect.objectContaining({
        description: 'SELECT * FROM does_not_exist',
        op: DB,
        status: 'internal_error',
        origin: ORIGIN,
        data: expect.objectContaining({
          'db.system.name': 'mysql',
          'db.query.text': 'SELECT * FROM does_not_exist',
        }),
      }),
    ]),
  };

  // mysql2 >= 3.20.0 publishes its own diagnostics channels, which the SDK subscribes to instead
  // of the orchestrion path asserted here. That range is covered by `mysql2-tracing-channel`, so
  // this suite pins versions below the boundary regardless of the version the workspace installs.
  // `Bun.build` can't bundle 1.x, because it calls `require()` with a computed path.
  describe.each(supports({ runtimes: ['node', 'deno'] }) ? ['1.4.2', '3.19.1'] : ['3.19.1'])('v%s', version => {
    createEsmAndCjsTests(
      __dirname,
      'scenario.mjs',
      'instrument.mjs',
      (createTestRunner, test) => {
        test('should auto-instrument `mysql2` package without connection.connect()', async () => {
          await createTestRunner().expect({ transaction: EXPECTED_TRANSACTION }).start().completed();
        });
      },
      { additionalDependencies: { mysql2: version } },
    );
  });
});
