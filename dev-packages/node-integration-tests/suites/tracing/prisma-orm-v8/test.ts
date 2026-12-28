import type { SerializedStreamedSpan, SerializedStreamedSpanContainer } from '@sentry/core';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { supports } from '../../../utils';
import {
  cleanupChildProcesses,
  createEsmAndCjsTests,
  createRunner,
  describeWithDockerCompose,
} from '../../../utils/runner';

afterAll(() => {
  cleanupChildProcesses();
});

function getSegment(container: SerializedStreamedSpanContainer): SerializedStreamedSpan {
  const segment = container.items.find(item => item.is_segment);
  expect(segment?.name).toBe('Test Transaction');
  return segment!;
}

function getQuerySpans(container: SerializedStreamedSpanContainer): SerializedStreamedSpan[] {
  const querySpans = container.items.filter(
    item => item.attributes['sentry.op']?.value === 'db' && item.attributes['db.query.text']?.value,
  );
  expect(querySpans.map(span => span.name)).toEqual(
    expect.arrayContaining(['INSERT "public"."User"', 'SELECT "public"."User"', 'DELETE "public"."User"']),
  );
  querySpans.forEach(span => {
    expect(span.attributes['sentry.origin']?.value).toBe('auto.db.postgres');
    expect(span.attributes['db.system.name']?.value).toBe('postgresql');
  });
  return querySpans;
}

function getOperationSpans(container: SerializedStreamedSpanContainer): SerializedStreamedSpan[] {
  return container.items.filter(item => item.attributes['sentry.origin']?.value === 'auto.db.prisma');
}

// Prisma 8 has no tracing surface: the operation spans come from the orchestrion channels the runtime hook
// injects, and the `pg` spans underneath stand in for v7's `db_query` spans.
describe.runIf(supports({ min: 22 }))('Prisma ORM v8 Tests', () => {
  describeWithDockerCompose('Prisma ORM v8', { workingDirectory: [__dirname] }, () => {
    createEsmAndCjsTests(
      __dirname,
      'scenario.mjs',
      'instrument.mjs',
      (createRunner, test) => {
        const testInstrumentedOperations = (): void => {
          test('should instrument Prisma ORM operations and nest their queries', async () => {
            await createRunner()
              .unordered()
              .expect({
                span: container => {
                  const segment = getSegment(container);
                  const querySpans = getQuerySpans(container);
                  const operationSpans = getOperationSpans(container);

                  expect(operationSpans.map(span => span.name)).toEqual([
                    'prisma:client:operation',
                    'prisma:client:operation',
                    'prisma:client:operation',
                    'prisma:client:operation',
                    'prisma:client:operation',
                  ]);
                  expect(operationSpans.map(span => span.attributes['method']?.value)).toEqual([
                    'create',
                    'all',
                    'firstOrThrow',
                    'updateFirst',
                    'deleteFirst',
                  ]);
                  operationSpans.forEach(span => {
                    const method = span.attributes['method']?.value;
                    expect(span.parent_span_id).toBe(segment.span_id);
                    expect(span.attributes).toMatchObject({
                      'sentry.origin': { value: 'auto.db.prisma', type: 'string' },
                      'sentry.op': { value: 'db', type: 'string' },
                      'db.operation.name': { value: method, type: 'string' },
                      'db.collection.name': { value: 'User', type: 'string' },
                      model: { value: 'User', type: 'string' },
                      name: { value: `User.${method}`, type: 'string' },
                    });
                  });

                  const queriesByOperation = (method: string): unknown[] => {
                    const operation = operationSpans.find(span => span.attributes['method']?.value === method);
                    return querySpans
                      .filter(span => span.parent_span_id === operation?.span_id)
                      .map(span => span.attributes['db.query.text']?.value);
                  };
                  expect(queriesByOperation('create')).toEqual(
                    expect.arrayContaining([expect.stringMatching(/^INSERT INTO "public"\."User" /)]),
                  );
                  expect(queriesByOperation('all')).toEqual([
                    expect.stringMatching(/^SELECT .* FROM "public"\."User"$/),
                  ]);
                  expect(queriesByOperation('firstOrThrow')).toEqual([
                    expect.stringMatching(/^SELECT .* FROM "public"\."User" WHERE .* LIMIT /),
                  ]);
                  expect(queriesByOperation('updateFirst')).toEqual(
                    expect.arrayContaining([expect.stringMatching(/^UPDATE "public"\."User" /)]),
                  );
                  expect(queriesByOperation('deleteFirst')).toEqual(
                    expect.arrayContaining([expect.stringMatching(/^DELETE FROM "public"\."User" /)]),
                  );
                  expect(querySpans.filter(span => span.parent_span_id === segment.span_id)).toEqual([]);
                },
              })
              .start()
              .completed();
          });
        };

        testInstrumentedOperations();
      },
      {
        copyPaths: ['prisma'],
      },
    );
  });
});

// The scenario asserts whether the runtime hook transformed Prisma. Before Node 24.13 the ESM hook runs on
// another thread, which cannot see the client, so it always transforms. The Bun suites also run with bundled
// scenarios, where the build transforms Prisma instead of the runtime hook.
describe.runIf(supports({ min: 24, runtimes: ['node'] }))('Prisma ORM v8 without its integration', () => {
  const instrument = join(__dirname, 'instrument-without-prisma.mjs');

  test('does not transform Prisma', async () => {
    await createRunner(__dirname, 'scenario-load.mjs')
      .withInstrument(instrument)
      .ensureNoErrorOutput()
      .start()
      .completed();
  });

  test('transforms Prisma when the integration is added after init()', async () => {
    await createRunner(__dirname, 'scenario-load.mjs')
      .withInstrument(instrument)
      .withEnv({ ADD_PRISMA_AFTER_INIT: '1' })
      .ensureNoErrorOutput()
      .start()
      .completed();
  });
});
