import { afterAll, describe, expect } from 'vitest';
import { SENTRY_ORIGIN } from '@sentry/conventions/attributes';
import { cleanupChildProcesses, createEsmAndCjsTests } from '../../../utils/runner';

describe('Google GenAI integration', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  createEsmAndCjsTests(__dirname, 'scenario-call-site.mjs', 'instrument.mjs', (createRunner, test) => {
    test('records where in the app each request was made', async () => {
      await createRunner()
        .expect({
          span: container => {
            const callSites = container.items
              .filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.google_genai')
              .map(span => ({
                function: span.attributes['code.function.name']?.value,
                file: span.attributes['code.file.path']?.value,
                line: span.attributes['code.line.number']?.value,
              }))
              .sort((a, b) => String(a.function).localeCompare(String(b.function)));
            expect(callSites).toEqual([
              {
                function: 'askGemini',
                file: expect.stringMatching(/scenario-call-site\.[cm]js$/),
                line: expect.any(Number),
              },
              {
                function: 'embedQuestion',
                file: expect.stringMatching(/scenario-call-site\.[cm]js$/),
                line: expect.any(Number),
              },
            ]);
          },
        })
        .start()
        .completed();
    });
  });
});
