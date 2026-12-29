import { URL_PATH, USER_AGENT_ORIGINAL } from '@sentry/conventions/attributes';
import { createTestServer } from '@sentry-internal/test-utils';
import { afterAll, describe, expect } from 'vitest';
import { supports } from '../../../../utils';
import { cleanupChildProcesses, createEsmTests } from '../../../../utils/runner';

// The other runtimes do not create spans for both kinds of requests.
describe.runIf(supports({ runtimes: ['node'] }))('outgoing request spans - user agent', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  createEsmTests(__dirname, 'scenario.mjs', 'instrument.mjs', (createRunner, test) => {
    test('does not include the user agent when dataCollection.httpHeaders.request is false', async () => {
      const [SERVER_URL, closeTestServer] = await createTestServer()
        .get('/http', () => {})
        .get('/fetch', () => {})
        .start();

      await createRunner()
        .withEnv({ SERVER_URL })
        .expect({
          span: container => {
            const spans = container.items.filter(span => !span.is_segment);

            expect(spans.map(span => span.attributes[URL_PATH]?.value).sort()).toEqual(['/fetch', '/http']);
            expect(spans.map(span => span.attributes[USER_AGENT_ORIGINAL])).toEqual([undefined, undefined]);
          },
        })
        .start()
        .completed();
      closeTestServer();
    });
  });
});
