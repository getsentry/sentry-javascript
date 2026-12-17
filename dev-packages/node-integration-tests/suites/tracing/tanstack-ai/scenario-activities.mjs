import * as Sentry from '@sentry/node';
import { openAiEmbeddings, startMockServer } from '@sentry-internal/node-integration-tests';
import { boolean, choice, decide, embed, summarize } from '@tanstack/ai';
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

// Streams like `ChatStreamSummarizeAdapter`, and sends its request with the OpenAI SDK.
const summarizeAdapter = {
  name: 'openai',
  model: 'summary-model',
  async summarize() {
    throw new Error('summarize() reads summarizeStream when it streams');
  },
  async *summarizeStream({ model }) {
    await client.embeddings.create({ model, input: ['item'] });
    yield { type: 'TEXT_MESSAGE_CONTENT', delta: 'A short text.' };
    yield {
      type: 'CUSTOM',
      name: 'generation:result',
      value: {
        id: 'summary-1',
        model: 'summary-model-1',
        summary: 'A short text.',
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      },
    };
  },
};

const failingAdapter = {
  name: 'openai',
  model: 'broken-model',
  async createEmbeddings() {
    throw new Error('Embedding service down');
  },
  // oxlint-disable-next-line require-yield -- the stream fails before its first chunk
  async *summarizeStream() {
    throw new Error('Summary service down');
  },
};

// Reports a failed request with a chunk, like the text adapters that `ChatStreamSummarizeAdapter` reads.
const runErrorAdapter = {
  name: 'openai',
  model: 'run-error-model',
  async *summarizeStream() {
    yield { type: 'RUN_ERROR', message: 'Summary request failed' };
  },
};

// Throws when it is called, before it returns a stream.
const throwingAdapter = {
  name: 'openai',
  model: 'throwing-model',
  summarizeStream() {
    throw new Error('Invalid summarize options');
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

  for await (const _chunk of summarize({ adapter: summarizeAdapter, text: 'A long text.', stream: true })) {
    // Read the whole stream.
  }

  await embed({ adapter: failingAdapter, input: 'a red guitar' }).catch(() => undefined);
  try {
    for await (const _chunk of summarize({ adapter: failingAdapter, text: 'A long text.', stream: true })) {
      // Read the whole stream.
    }
  } catch {
    // The span records the error.
  }
  for await (const _chunk of summarize({ adapter: runErrorAdapter, text: 'A long text.', stream: true })) {
    // Read the whole stream.
  }
  try {
    for await (const _chunk of summarize({ adapter: throwingAdapter, text: 'A long text.', stream: true })) {
      // Read the whole stream.
    }
  } catch {
    // The span records the error.
  }
});

server.close();
