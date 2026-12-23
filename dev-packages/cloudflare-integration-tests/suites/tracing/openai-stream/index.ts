import * as Sentry from '@sentry/cloudflare';
import OpenAI from 'openai';

interface Env {
  SENTRY_DSN: string;
}

const chunks = [
  {
    id: 'chatcmpl-stream123',
    object: 'chat.completion.chunk',
    created: 1677652288,
    model: 'gpt-3.5-turbo',
    choices: [{ index: 0, delta: { role: 'assistant', content: 'Paris' }, finish_reason: null }],
  },
  {
    id: 'chatcmpl-stream123',
    object: 'chat.completion.chunk',
    created: 1677652288,
    model: 'gpt-3.5-turbo',
    choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
    usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 },
  },
];

// Return canned server-sent events so the `openai` SDK runs on workerd without hitting the network.
const mockFetch: typeof fetch = async () =>
  new Response([...chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`), 'data: [DONE]\n\n'].join(''), {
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
      const client = Sentry.instrumentOpenAiClient(new OpenAI({ apiKey: 'mock-api-key', fetch: mockFetch }));

      const stream = await client.chat.completions.create({
        model: 'gpt-3.5-turbo',
        messages: [{ role: 'user', content: 'What is the capital of France?' }],
        stream: true,
      });

      // Workers usually hand a stream on as a response body. `tee()` keeps a copy, as for logging the reply.
      const [body] = stream.tee();
      return new Response(await new Response(body.toReadableStream()).text());
    },
  },
);
