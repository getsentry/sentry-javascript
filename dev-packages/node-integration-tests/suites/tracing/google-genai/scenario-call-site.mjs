import { GoogleGenAI } from '@google/genai';
import * as Sentry from '@sentry/node';
import express from 'express';
import { googleGenAiResponse, startMockServer } from '@sentry-internal/node-integration-tests';

function startMockApi() {
  const app = express();
  app.use(express.json());

  app.post('/:apiVersion/models/:model\\:generateContent', (_req, res) => {
    res.send(googleGenAiResponse());
  });

  app.post('/:apiVersion/models/:model\\:batchEmbedContents', (_req, res) => {
    res.send({ embeddings: [{ values: [0.1, 0.2, 0.3] }] });
  });

  return startMockServer(app);
}

async function askGemini(client) {
  return client.models.generateContent({ model: 'gemini-1.5-flash', contents: 'What is the capital of France?' });
}

async function embedQuestion(client) {
  return client.models.embedContent({ model: 'text-embedding-004', contents: 'What is the capital of France?' });
}

async function run() {
  const server = await startMockApi();

  await Sentry.startSpan({ op: 'function', name: 'main' }, async () => {
    const client = new GoogleGenAI({ apiKey: 'mock-api-key', httpOptions: { baseUrl: server.url } });
    await askGemini(client);
    await embedQuestion(client);
  });

  server.close();
}

run();
