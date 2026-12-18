import { Mistral } from '@mistralai/mistralai';
import * as Sentry from '@sentry/node';
import express from 'express';
import { openAiEmbeddings, startMockServer } from '@sentry-internal/node-integration-tests';

function startMockApi() {
  const app = express();
  app.use(express.json());

  app.post('/v1/embeddings', (req, res) => {
    const { model, inputs } = req.body;

    if (model === 'error-model') {
      res.status(404).set('x-request-id', 'mock-request-123').end('Model not found');
      return;
    }

    // Distinct id per call shape so tests can target the single-input span unambiguously.
    res.send(openAiEmbeddings(model, { id: Array.isArray(inputs) ? 'embd-mock-multi' : 'embd-mock123' }));
  });

  return startMockServer(app);
}

export async function run(name = 'main') {
  const server = await startMockApi();

  await Sentry.startSpan({ op: 'function', name }, async () => {
    const client = new Mistral({
      apiKey: 'mock-api-key',
      serverURL: server.url,
    });

    await client.embeddings.create({
      model: 'mistral-embed',
      inputs: 'Embedding test!',
    });

    try {
      await client.embeddings.create({
        model: 'error-model',
        inputs: 'Error embedding test!',
      });
    } catch {
      // expected
    }

    await client.embeddings.create({
      model: 'mistral-embed',
      inputs: ['First input text', 'Second input text'],
    });
  });

  await Sentry.flush(2000);
  server.close();
}

if (!process.env.MISTRAL_SCENARIOS) {
  run();
}
