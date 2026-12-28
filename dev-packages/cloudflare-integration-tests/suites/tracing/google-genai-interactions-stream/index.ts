import { GoogleGenAI } from '@google/genai';
import * as Sentry from '@sentry/cloudflare';

interface Env {
  SENTRY_DSN: string;
}

const usage = { total_input_tokens: 10, total_output_tokens: 6, total_tokens: 16 };

const events = [
  { event_type: 'content.delta', index: 0, delta: { type: 'text', text: 'Paris' } },
  {
    event_type: 'interaction.complete',
    interaction: { id: 'interaction-stream123', status: 'completed', model: 'gemini-2.5-flash', usage },
  },
];

// `@google/genai` has no per-client fetch option, so override the global `fetch` for the Gemini host only and
// keep Sentry envelope delivery on the original.
const originalFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (!url.includes('generativelanguage.googleapis.com')) {
    return originalFetch(input, init);
  }
  return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}) as typeof fetch;

export default Sentry.withSentry(
  (env: Env) => ({
    dsn: env.SENTRY_DSN,
    tracesSampleRate: 1.0,
  }),
  {
    async fetch() {
      const client = Sentry.instrumentGoogleGenAIClient(new GoogleGenAI({ apiKey: 'mock-api-key' }));

      const stream = await client.interactions.create({
        model: 'gemini-2.5-flash',
        input: 'What is the capital of France?',
        stream: true,
      });

      // Workers usually hand the stream on as a response body.
      return new Response(stream.toReadableStream(), { headers: { 'content-type': 'application/x-ndjson' } });
    },
  },
);
