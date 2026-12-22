import * as Sentry from '@sentry/node';
import express from 'express';
import OpenAI from 'openai';
import { startMockServer } from '@sentry-internal/node-integration-tests';

function startMockApi() {
  const app = express();
  app.use(express.json());

  // Never finishes a response, so each request only ends when the client gives up on it.
  app.post('/openai/chat/completions', (req, res) => {
    if (req.body.model.endsWith('mid-stream')) {
      const chunk = {
        id: 'chatcmpl-abort',
        object: 'chat.completion.chunk',
        model: req.body.model,
        choices: [{ index: 0, delta: { role: 'assistant', content: 'Partial' } }],
      };
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify(chunk)}\n\n`);
    }
  });

  return startMockServer(app);
}

function abortAfter(ms) {
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
}

async function run() {
  const server = await startMockApi();

  await Sentry.startSpan({ op: 'function', name: 'main' }, async () => {
    const client = new OpenAI({
      baseURL: `${server.url}/openai`,
      apiKey: 'mock-api-key',
      maxRetries: 0,
    });
    const messages = [{ role: 'user', content: 'Aborted by the caller' }];

    const requests = [
      [{ model: 'abort-before-stream', stream: true }, () => ({ signal: abortAfter(50) })],
      [{ model: 'abort-non-streaming' }, () => ({ signal: abortAfter(50) })],
      [{ model: 'timeout-before-stream', stream: true }, () => ({ timeout: 50 })],
      [{ model: 'timeout-non-streaming' }, () => ({ timeout: 50 })],
    ];
    for (const [params, requestOptions] of requests) {
      try {
        await client.chat.completions.create({ ...params, messages }, requestOptions());
      } catch {
        // Error expected
      }
    }

    const controller = new AbortController();
    const abortedStream = await client.chat.completions.create(
      { model: 'abort-mid-stream', stream: true, messages },
      { signal: controller.signal },
    );
    for await (const _ of abortedStream) {
      controller.abort();
    }

    const timedOutStream = await client.chat.completions.create(
      { model: 'timeout-mid-stream', stream: true, messages },
      { signal: AbortSignal.timeout(500) },
    );
    for await (const _ of timedOutStream) {
      void _;
    }
  });

  await Sentry.flush(2000);

  server.close();
}

run();
