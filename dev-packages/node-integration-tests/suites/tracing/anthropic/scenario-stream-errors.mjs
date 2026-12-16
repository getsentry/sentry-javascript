import Anthropic from '@anthropic-ai/sdk';
import * as Sentry from '@sentry/node';
import express from 'express';
import { anthropicMessageStream, startMockServer } from '@sentry-internal/node-integration-tests';

let midwayResponse;

// Dropping the connection on a timer can discard text the client has not read yet. The instrumentation has
// processed an event before the caller sees it, so dropping it from the caller's loop keeps the text recorded.
function dropMidwayResponse(event) {
  if (event.type === 'content_block_delta') {
    midwayResponse?.destroy();
    midwayResponse = undefined;
  }
}

function startMockAnthropicServer() {
  const app = express();
  app.use(express.json());

  app.post('/anthropic/v1/messages', (req, res) => {
    const model = req.body.model;

    // Fail before any streaming begins.
    if (model === 'error-stream-init') {
      res
        .status(400)
        .set('x-request-id', 'mock-stream-init-error')
        .send({ type: 'error', error: { type: 'invalid_request_error', message: 'Failed to initialize stream' } });
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });

    // Start a valid stream and keep it open; the client drops the connection once it has read the text.
    if (model === 'error-stream-midway') {
      const events = anthropicMessageStream(model, {
        id: 'msg_error_stream_1',
        content: 'This stream will ',
        usage: { input_tokens: 5, output_tokens: 0 },
      }).slice(0, 3);
      for (const event of events) {
        res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      }
      midwayResponse = res;
      return;
    }

    res.end();
  });

  return startMockServer(app);
}

async function run() {
  const server = await startMockAnthropicServer();

  await Sentry.startSpan({ op: 'function', name: 'main' }, async () => {
    const client = new Anthropic({
      apiKey: 'mock-api-key',
      baseURL: `${server.url}/anthropic`,
    });

    // 1) Error on stream initialization with messages.create
    try {
      const stream = await client.messages.create({
        model: 'error-stream-init',
        messages: [{ role: 'user', content: 'This will fail immediately' }],
        stream: true,
      });
      for await (const _ of stream) {
        void _;
      }
    } catch {
      // Error expected
    }

    // 2) Error on stream initialization with messages.stream
    try {
      const stream = client.messages.stream({
        model: 'error-stream-init',
        messages: [{ role: 'user', content: 'This will also fail immediately' }],
      });
      for await (const _ of stream) {
        void _;
      }
    } catch {
      // Error expected
    }

    // 3) Error midway through streaming with messages.create
    try {
      const stream = await client.messages.create({
        model: 'error-stream-midway',
        messages: [{ role: 'user', content: 'This will fail midway' }],
        stream: true,
      });
      for await (const event of stream) {
        dropMidwayResponse(event);
      }
    } catch {
      // Error expected
    }

    // 4) Error midway through streaming with messages.stream
    try {
      const stream = client.messages.stream({
        model: 'error-stream-midway',
        messages: [{ role: 'user', content: 'This will also fail midway' }],
      });
      for await (const event of stream) {
        dropMidwayResponse(event);
      }
    } catch {
      // Error expected
    }
  });

  await Sentry.flush(2000);

  server.close();
}

run();
