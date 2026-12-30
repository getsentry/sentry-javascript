import { FAAS_TRIGGER, SENTRY_OP, SENTRY_ORIGIN } from '@sentry/conventions/attributes';
import { FUNCTION } from '@sentry/conventions/op';
import { expect, it } from 'vitest';
import { createRunner } from '../../runner';
import { getSpansFromEnvelope } from '../../spanUtils';

const RAW_EMAIL = [
  'From: Sender <sender@example.com>',
  'To: Recipient <recipient@example.com>',
  'Subject: Test',
  'Message-ID: <test@example.com>',
  'Date: Thu, 17 Dec 2026 10:00:00 +0000',
  'MIME-Version: 1.0',
  'Content-Type: text/plain',
  '',
  'Hello',
].join('\r\n');

it('creates a segment span for the email method of a WorkerEntrypoint class', async ({ signal }) => {
  const runner = createRunner(__dirname)
    .expect(envelope => {
      const spans = getSpansFromEnvelope(envelope);

      expect(spans).toHaveLength(1);
      expect(spans[0]).toEqual(
        expect.objectContaining({
          name: 'email',
          is_segment: true,
          status: 'ok',
          attributes: expect.objectContaining({
            [SENTRY_OP]: { type: 'string', value: FUNCTION },
            [SENTRY_ORIGIN]: { type: 'string', value: 'auto.faas.cloudflare.email' },
            [FAAS_TRIGGER]: { type: 'string', value: 'email' },
          }),
        }),
      );
    })
    .start(signal);

  // The local email trigger of `vite preview`. It calls `email` over RPC, and the request fails when the Worker
  // has no `email` method that RPC can call.
  await runner.makeRequest('post', '/cdn-cgi/local/email?from=sender%40example.com&to=recipient%40example.com', {
    data: RAW_EMAIL,
  });
  await runner.completed();
});
