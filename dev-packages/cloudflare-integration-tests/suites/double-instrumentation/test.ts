import { expect, it } from 'vitest';
import { eventEnvelope } from '../../expect';
import { createRunner } from '../../runner';

it('Only sends one error event when withSentry is called twice', async ({ signal }) => {
  const runner = createRunner(__dirname)
    .expect(
      eventEnvelope(
        {
          transaction: 'GET /error',
          level: 'error',
          contexts: { runtime: { name: 'cloudflare' } },
          exception: {
            values: [
              {
                type: 'Error',
                value: 'Test error from double-instrumented worker',
                stacktrace: {
                  frames: expect.any(Array),
                },
                mechanism: { type: 'auto.http.cloudflare', handled: false },
              },
            ],
          },
          request: {
            cookies: {},
            headers: expect.any(Object),
            method: 'GET',
            url: expect.any(String),
          },
        },
        // `/error` resolves to a raw URL span (source `url`), so the TwP DSC omits the span name.
        { includeTransaction: false },
      ),
    )
    // The http.server span is streamed in parallel with the error event. Either can arrive first
    // at the mock server, so ignore it here to keep the assertion focused on the error event.
    .ignore('span')
    .start(signal);
  await runner.makeRequest('get', '/error', { expectError: true });
  await runner.completed();
});

it('Successful response works when withSentry is called twice', async ({ signal }) => {
  const runner = createRunner(__dirname).start(signal);
  const response = await runner.makeRequest<string>('get', '/');
  expect(response).toBe('ok');
});
