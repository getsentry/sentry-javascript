import { afterAll, describe, expect } from 'vitest';
import { cleanupChildProcesses, createEsmAndCjsTests } from '../../../utils/runner';

describe.each(['14.0.0', '^15'])('GraphQL positional `execute` arguments (graphql %s)', version => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  createEsmAndCjsTests(
    __dirname,
    'scenario.mjs',
    'instrument.mjs',
    (createTestRunner, test) => {
      test('keeps the result of a `fieldResolver` passed as the last argument', async () => {
        await createTestRunner()
          .expect({
            span: container => {
              const segment = container.items.find(span => span.is_segment);
              expect(segment?.attributes['test.result']?.value).toBe('{"data":{"hello":"from field resolver"}}');

              const executeSpan = container.items.find(
                span => span.attributes['graphql.processing.type']?.value === 'execute',
              );
              expect(executeSpan?.name).toBe('GraphQL query');
              expect(executeSpan?.status).toBe('ok');
            },
          })
          .start()
          .completed();
      });
    },
    { additionalDependencies: { graphql: version } },
  );
});
