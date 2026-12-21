import * as Sentry from '@sentry/node';
import express from 'express';
import OpenAI from 'openai';
import { startMockServer } from '@sentry-internal/node-integration-tests';

function startMockApi() {
  const app = express();
  app.use(express.json());

  app.post('/openai/chat/completions', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });

    const chunks = [
      {
        id: 'chatcmpl-midway',
        object: 'chat.completion.chunk',
        model: req.body.model,
        choices: [{ index: 0, delta: { role: 'assistant', content: 'This stream will ' } }],
      },
      {
        id: 'chatcmpl-midway',
        object: 'chat.completion.chunk',
        model: req.body.model,
        choices: [{ index: 0, delta: { content: 'be cut off' } }],
      },
    ];
    chunks.forEach((chunk, index) => {
      setTimeout(() => res.write(`data: ${JSON.stringify(chunk)}\n\n`), index * 10);
    });

    // The midway case drops the connection after the chunks are parsed, without a final chunk or `[DONE]`.
    setTimeout(
      () => (req.body.model === 'midway-error' ? res.destroy() : res.end('data: [DONE]\n\n')),
      chunks.length * 10 + 50,
    );
  });

  return startMockServer(app);
}

// A transport that gives up on the response body with an `AbortError`, which openai reads as a stop and ends the
// stream without an error.
async function interruptedFetch() {
  const encoder = new TextEncoder();
  const events = [
    {
      id: 'chatcmpl-interrupted',
      object: 'chat.completion.chunk',
      model: 'interrupted',
      choices: [{ index: 0, delta: { role: 'assistant', content: 'This stream will ' } }],
    },
  ];
  const body = new ReadableStream({
    pull(controller) {
      const event = events.shift();
      if (event) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      } else {
        controller.error(new DOMException('The operation was aborted.', 'AbortError'));
      }
    },
  });
  return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
}

async function run() {
  const server = await startMockApi();

  await Sentry.startSpan({ op: 'function', name: 'main' }, async () => {
    const client = new OpenAI({
      baseURL: `${server.url}/openai`,
      apiKey: 'mock-api-key',
    });

    try {
      const stream = await client.chat.completions.create({
        model: 'midway-error',
        messages: [{ role: 'user', content: 'This will fail midway' }],
        stream: true,
      });
      for await (const _ of stream) {
        void _;
      }
    } catch {
      // Error expected
    }

    const stream = await client.chat.completions.create({
      model: 'early-break',
      messages: [{ role: 'user', content: 'The caller stops reading after the first chunk' }],
      stream: true,
    });
    for await (const _ of stream) {
      break;
    }

    const stoppedStream = await client.chat.completions.create({
      model: 'controller-abort',
      messages: [{ role: 'user', content: 'The caller stops the request after the first chunk' }],
      stream: true,
    });
    for await (const _ of stoppedStream) {
      stoppedStream.controller.abort();
    }

    const interruptedClient = new OpenAI({ apiKey: 'mock-api-key', fetch: interruptedFetch });
    const interruptedStream = await interruptedClient.chat.completions.create({
      model: 'interrupted',
      messages: [{ role: 'user', content: 'The connection drops midway' }],
      stream: true,
    });
    for await (const _ of interruptedStream) {
      void _;
    }
  });

  await Sentry.flush(2000);

  server.close();
}

run();
