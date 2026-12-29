import * as Sentry from '@sentry/cloudflare';
import { MockAi } from './mocks';

interface Env {
  SENTRY_DSN: string;
}

// Stands in for the `env.AI` binding: the binding object exists before the request, but is only
// reachable through `env` inside the handler.
const aiBinding = new MockAi();

export default Sentry.withSentry(
  (env: Env) => ({
    dsn: env.SENTRY_DSN,
    tracesSampleRate: 1.0,
    // Responses only. Asserting that prompts are *absent* is what makes this suite fail if the
    // binding is ever wrapped before the SDK is initialized again, since the fallback collects both.
    dataCollection: { genAI: { inputs: false } },
  }),
  {
    async fetch(request) {
      // Wrapped in-request, mirroring how `@sentry/cloudflare` instruments `env.AI` on first
      // property access: after `withSentry` has initialized the SDK, so `dataCollection.genAI`
      // is visible when recording options are resolved.
      const ai = Sentry.instrumentWorkersAiClient(aiBinding);

      const url = new URL(request.url);

      if (url.pathname === '/error') {
        // The Workers AI integration deliberately does not call `captureException` itself.
        // A failing `run` must bubble up out of the handler so the top-level Cloudflare
        // instrumentation reports it instead — showing up in Sentry exactly once.
        const result = await ai.run('error-model', { prompt: 'Hello' });
        return new Response(JSON.stringify(result));
      }

      if (url.pathname === '/evaluate') {
        const result = await ai.run('typesafe/jev', {
          state: 'Help! My payouts have been failing for 3 days.',
          questions: { is_urgent: { type: 'noul', instructions: 'Does this convey urgency?' } },
        });
        return new Response(JSON.stringify(result));
      }

      if (url.pathname === '/evaluate-clef') {
        const result = await ai.run('@cf/cloudflare/clef', {
          model: 'clef',
          state: 'Checkout has been failing for every customer for the last hour.',
          questions: { urgent: { type: 'noul', instructions: 'Is this support request urgent?' } },
        });
        return new Response(JSON.stringify(result));
      }

      if (url.pathname === '/extract-clairic') {
        const result = await ai.run('@cf/cloudflare/clairic', {
          model: 'clairic',
          state: 'Invoice INV-2291 from Northwind Supply. Total due: $1,080.00.',
          fields: {
            invoice_number: { type: 'text' },
            total: { type: 'number', decimals: 2, unit: 'USD', instructions: 'Amount due' },
          },
        });
        return new Response(JSON.stringify(result));
      }

      if (url.pathname === '/reasoning' || url.pathname === '/reasoning-stream') {
        const stream = url.pathname === '/reasoning-stream';
        const result = await ai.run('@cf/google/gemma-4-26b-a4b-it', {
          messages: [{ role: 'user', content: 'Weather in Busan tomorrow? Use the tool.' }],
          stream,
        });
        return new Response(stream ? await new Response(result as ReadableStream).text() : JSON.stringify(result));
      }

      if (url.pathname === '/stream') {
        const stream = (await ai.run('@cf/meta/llama-3.1-8b-instruct', {
          messages: [{ role: 'user', content: 'What is the capital of France?' }],
          stream: true,
        })) as ReadableStream;

        const text = await new Response(stream).text();
        return new Response(text);
      }

      const result = await ai.run('@cf/meta/llama-3.1-8b-instruct', {
        messages: [
          { role: 'system', content: 'You are a helpful assistant.' },
          { role: 'user', content: 'What is the capital of France?' },
        ],
        temperature: 0.7,
        max_tokens: 100,
      });

      return new Response(JSON.stringify(result));
    },
  },
);
