import { OpenAIEmbeddings } from '@langchain/openai';
import * as Sentry from '@sentry/node';
import express from 'express';
import { openAiEmbeddings, startMockServer } from '@sentry-internal/node-integration-tests';

function startMockApi() {
  const app = express();
  app.use(express.json());

  app.post('/v1/embeddings', (req, res) => {
    const { model, input } = req.body;
    res.json(openAiEmbeddings(model, { count: Array.isArray(input) ? input.length : 1 }));
  });

  return startMockServer(app);
}

async function embedQuestion(embeddings) {
  return embeddings.embedQuery('What is the capital of France?');
}

async function embedArticles(embeddings) {
  return embeddings.embedDocuments(['Paris is the capital of France.', 'Berlin is the capital of Germany.']);
}

async function run() {
  const server = await startMockApi();

  await Sentry.startSpan({ op: 'function', name: 'main' }, async () => {
    const embeddings = new OpenAIEmbeddings({
      model: 'text-embedding-3-small',
      apiKey: 'mock-api-key',
      configuration: { baseURL: `${server.url}/v1` },
    });
    await embedQuestion(embeddings);
    await embedArticles(embeddings);
  });

  await Sentry.flush(2000);
  server.close();
}

run();
