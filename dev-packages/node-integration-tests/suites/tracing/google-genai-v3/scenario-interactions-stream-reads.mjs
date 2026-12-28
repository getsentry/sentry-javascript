import { GoogleGenAI } from '@google/genai';
import * as Sentry from '@sentry/node';
import express from 'express';
import { startMockServer, streamSseEvents } from '@sentry-internal/node-integration-tests';

const USAGE = { total_input_tokens: 10, total_output_tokens: 6, total_tokens: 16 };

function startMockGoogleGenAIServer() {
  const app = express();
  app.use(express.json());

  app.post('/:version/interactions', (req, res) => {
    const id = `interaction-${req.body.input}`;
    streamSseEvents(res, [
      { event_type: 'step.start', index: 0, step: { type: 'model_output' } },
      { event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'Hello' } },
      { event_type: 'step.stop', index: 0 },
      {
        event_type: 'interaction.completed',
        interaction: { id, status: 'completed', model: req.body.model, usage: USAGE },
      },
    ]);
  });

  return startMockServer(app);
}

async function drainReader(stream) {
  const reader = stream.getReader();
  while (!(await reader.read()).done) {
    // consume
  }
}

async function run() {
  const server = await startMockGoogleGenAIServer();

  await Sentry.startSpan({ op: 'function', name: 'main' }, async mainSpan => {
    const client = new GoogleGenAI({ apiKey: 'mock-api-key', httpOptions: { baseUrl: server.url } });
    const stream = input => client.interactions.create({ model: 'gemini-2.5-flash', input, stream: true });

    await drainReader(await stream('reader'));

    await drainReader((await stream('pipe')).pipeThrough(new TransformStream()));

    const [left, right] = (await stream('tee')).tee();
    await Promise.all([drainReader(left), drainReader(right)]);

    const kept = await stream('values');
    for await (const _event of kept.values({ preventCancel: true })) {
      break;
    }
    let remainingEvents = 0;
    for await (const _event of kept) {
      remainingEvents++;
    }
    mainSpan.setAttribute('remaining_events', remainingEvents);
  });

  server.close();
}

run();
