import { expect, it } from 'vitest';
import { eventEnvelope } from '../../../expect';
import { createRunner } from '../../../runner';

it('Captures JSON request body', async ({ signal }) => {
  const runner = createRunner(__dirname)
    .expect(
      eventEnvelope(
        {
          server_name: 'http-server',
          transaction: 'POST /post-json',
          level: 'info',
          message: 'POST JSON request',
          request: {
            cookies: {},
            headers: expect.any(Object),
            method: 'POST',
            url: expect.stringContaining('/post-json'),
            data: '{"username":"test","action":"login"}',
          },
        },
        // Raw URL span (source `url`), so the TwP DSC omits the span name.
        { includeTransaction: false },
      ),
    )
    .start(signal);

  await runner.makeRequest('post', '/post-json', {
    headers: { 'content-type': 'application/json' },
    data: JSON.stringify({ username: 'test', action: 'login' }),
  });

  await runner.completed();
});

it('Captures form-urlencoded request body', async ({ signal }) => {
  const runner = createRunner(__dirname)
    .expect(
      eventEnvelope(
        {
          server_name: 'http-server',
          transaction: 'POST /post-form',
          level: 'info',
          message: 'POST form request',
          request: {
            cookies: {},
            headers: expect.any(Object),
            method: 'POST',
            url: expect.stringContaining('/post-form'),
            data: 'username=test&password=secret',
          },
        },
        // Raw URL span (source `url`), so the TwP DSC omits the span name.
        { includeTransaction: false },
      ),
    )
    .start(signal);

  await runner.makeRequest('post', '/post-form', {
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    data: 'username=test&password=secret',
  });

  await runner.completed();
});

it('Captures plain text request body', async ({ signal }) => {
  const runner = createRunner(__dirname)
    .expect(
      eventEnvelope(
        {
          server_name: 'http-server',
          transaction: 'POST /post-text',
          level: 'info',
          message: 'POST text request',
          request: {
            cookies: {},
            headers: expect.any(Object),
            method: 'POST',
            url: expect.stringContaining('/post-text'),
            data: 'This is plain text content',
          },
        },
        // Raw URL span (source `url`), so the TwP DSC omits the span name.
        { includeTransaction: false },
      ),
    )
    .start(signal);

  await runner.makeRequest('post', '/post-text', {
    headers: { 'content-type': 'text/plain' },
    data: 'This is plain text content',
  });

  await runner.completed();
});

it('Does not capture body for POST without content', async ({ signal }) => {
  const runner = createRunner(__dirname)
    .expect(
      eventEnvelope(
        {
          server_name: 'http-server',
          transaction: 'POST /post-no-body',
          level: 'info',
          message: 'POST no body request',
          request: {
            cookies: {},
            headers: expect.any(Object),
            method: 'POST',
            url: expect.stringContaining('/post-no-body'),
          },
        },
        // Raw URL span (source `url`), so the TwP DSC omits the span name.
        { includeTransaction: false },
      ),
    )
    .start(signal);

  await runner.makeRequest('post', '/post-no-body', {});

  await runner.completed();
});
