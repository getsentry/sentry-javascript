import Anthropic from '@anthropic-ai/sdk';
import * as Sentry from '@sentry/node';
import express from 'express';
import { anthropicMessageStream, startMockServer } from '@sentry-internal/node-integration-tests';

function startMockAnthropicServer() {
  const app = express();
  app.use(express.json());

  // Never completes a response, so each request only ends when the client gives up on it.
  app.post('/anthropic/v1/messages', (req, res) => {
    if (!req.body.model.endsWith('-mid-stream')) {
      return;
    }

    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const [messageStart] = anthropicMessageStream(req.body.model, { id: 'msg_abort', content: 'Hi' });
    res.write(`event: ${messageStart.type}\ndata: ${JSON.stringify(messageStart)}\n\n`);
  });

  return startMockServer(app);
}

function abortAfter(ms) {
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
}

async function run() {
  const server = await startMockAnthropicServer();

  await Sentry.startSpan({ op: 'function', name: 'main' }, async () => {
    const client = new Anthropic({
      apiKey: 'mock-api-key',
      baseURL: `${server.url}/anthropic`,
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
        await client.messages.create({ ...params, max_tokens: 100, messages }, requestOptions());
      } catch {
        // Error expected
      }
    }

    const midStreamRequests = [
      ['abort-mid-stream', undefined],
      // The reason that `AbortSignal.timeout()` aborts with
      ['signal-timeout-mid-stream', new DOMException('The operation timed out', 'TimeoutError')],
    ];
    for (const [model, reason] of midStreamRequests) {
      const controller = new AbortController();
      const stream = await client.messages.create(
        { model, stream: true, max_tokens: 100, messages },
        { signal: controller.signal },
      );
      // The SDK ends the stream without an error.
      for await (const _event of stream) {
        controller.abort(reason);
      }
    }

    const streamRequests = [
      [{ model: 'stream-helper-abort' }, () => ({ signal: abortAfter(50) })],
      [{ model: 'stream-helper-signal-timeout' }, () => ({ signal: AbortSignal.timeout(50) })],
    ];
    for (const [params, requestOptions] of streamRequests) {
      try {
        await client.messages.stream({ ...params, max_tokens: 100, messages }, requestOptions()).finalMessage();
      } catch {
        // Error expected
      }
    }
  });

  server.closeAllConnections();
  server.close();
}

run();
