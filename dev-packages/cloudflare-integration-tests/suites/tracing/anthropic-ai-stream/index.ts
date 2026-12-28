import Anthropic from '@anthropic-ai/sdk';
import * as Sentry from '@sentry/cloudflare';

interface Env {
  SENTRY_DSN: string;
}

const message = { id: 'msg_stream123', type: 'message', role: 'assistant', model: 'claude-3-haiku-20240307' };

const events = [
  { type: 'message_start', message: { ...message, content: [], usage: { input_tokens: 10, output_tokens: 0 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Paris' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
  { type: 'message_stop' },
];

// Return canned server-sent events so the `@anthropic-ai/sdk` runs on workerd without hitting the network.
const mockFetch: typeof fetch = async () =>
  new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''), {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });

export default Sentry.withSentry(
  (env: Env) => ({
    dsn: env.SENTRY_DSN,
    tracesSampleRate: 1.0,
  }),
  {
    async fetch() {
      const client = Sentry.instrumentAnthropicAiClient(new Anthropic({ apiKey: 'mock-api-key', fetch: mockFetch }));

      const stream = await client.messages.create({
        model: 'claude-3-haiku-20240307',
        messages: [{ role: 'user', content: 'What is the capital of France?' }],
        max_tokens: 100,
        stream: true,
      });

      // Workers usually hand the stream on as a response body.
      return new Response(stream.toReadableStream(), { headers: { 'content-type': 'application/x-ndjson' } });
    },
  },
);
