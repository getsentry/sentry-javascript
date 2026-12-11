import * as Sentry from '@sentry/node';
import { openAiEmbeddings, startMockServer } from '@sentry-internal/node-integration-tests';
import { boolean, choice, decide, embed } from '@tanstack/ai';
import express from 'express';
import OpenAI from 'openai';

const app = express();
app.use(express.json());
app.post('/openai/embeddings', (req, res) => {
  res.send(openAiEmbeddings(req.body.model, { count: req.body.input.length }));
});
const server = await startMockServer(app);
const client = new OpenAI({ baseURL: `${server.url}/openai`, apiKey: 'mock-api-key' });

// Sends its request with the OpenAI SDK, like the embedding adapter of `@tanstack/ai-openai`.
const embeddingAdapter = {
  name: 'openai',
  model: 'text-embedding-3-small',
  async createEmbeddings({ model, input }) {
    const response = await client.embeddings.create({ model, input: input.map(() => 'item') });
    return {
      id: response.id,
      model: response.model,
      embeddings: response.data.map(({ embedding, index }) => ({ vector: embedding, index })),
      usage: { promptTokens: response.usage.prompt_tokens, totalTokens: response.usage.total_tokens },
    };
  },
};

const deciderAdapter = {
  name: 'typesafe',
  model: 'jev-latest',
  async evaluate() {
    return {
      id: 'decision-1',
      model: 'jev-1',
      answers: {
        refund: { type: 'noul', noul: 0.9 },
        queue: { type: 'choice', choice: 'billing', confidence: 0.8, probabilities: { billing: 0.8, tech: 0.2 } },
      },
      usage: { promptTokens: 12, completionTokens: 3, totalTokens: 15 },
    };
  },
};

const failingAdapter = {
  name: 'openai',
  model: 'broken-model',
  async createEmbeddings() {
    throw new Error('Embedding service down');
  },
};

await Sentry.startSpan({ name: 'main' }, async () => {
  await embed({
    adapter: embeddingAdapter,
    input: ['a red guitar', { type: 'image', source: { type: 'data', value: 'AAAA', mimeType: 'image/png' } }],
  });

  await decide({
    adapter: deciderAdapter,
    state: { ticket: 'I want my money back.' },
    questions: {
      refund: boolean({ instructions: 'Is the customer asking for a refund?' }),
      queue: choice({ instructions: 'Which team should handle this ticket?', options: { billing: null, tech: null } }),
    },
  });

  await embed({ adapter: failingAdapter, input: 'a red guitar' }).catch(() => undefined);
});

server.close();
