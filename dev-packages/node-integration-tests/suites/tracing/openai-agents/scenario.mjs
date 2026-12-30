import { Agent, OpenAIProvider, Runner } from '@openai/agents';
import * as Sentry from '@sentry/node';
import express from 'express';
import { openAiResponse, startMockServer, streamSseEvents } from '@sentry-internal/node-integration-tests';

function startMockApi() {
  const app = express();
  app.use(express.json());

  app.post('/responses', (req, res) => {
    const { model, stream, tools } = req.body;

    if (model === 'error-model') {
      // 400 is not retried by the SDK.
      res.status(400).json({ error: { message: 'Provider unavailable' } });
      return;
    }

    if (model === 'hanging-model') {
      // Only ends when the client gives up on it.
      return;
    }

    const response = openAiResponse(model, { text: 'Your order is refunded.' });
    const handoff = tools.find(tool => tool.name.startsWith('transfer_to_'));
    if (handoff) {
      response.output = [
        {
          type: 'function_call',
          id: 'fc_1',
          call_id: 'call_1',
          name: handoff.name,
          arguments: '{}',
          status: 'completed',
        },
      ];
    }

    if (stream) {
      streamSseEvents(res, [{ type: 'response.completed', sequence_number: 0, response }]);
    } else {
      res.send(response);
    }
  });

  return startMockServer(app);
}

async function run() {
  const server = await startMockApi();

  const returns = new Agent({ name: 'Returns' });
  const broken = new Agent({ name: 'Broken', model: 'error-model' });
  const slow = new Agent({ name: 'Slow', model: 'hanging-model' });
  const runner = new Runner({
    workflowName: 'Customer service',
    model: 'gpt-4.1-mini',
    modelProvider: new OpenAIProvider({ apiKey: 'mock-api-key', baseURL: server.url }),
    // The Agents SDK does not call its trace processors then, and our spans must not depend on them.
    tracingDisabled: true,
  });

  // The runs share a runner and overlap, so a handoff in one must not move the calls of another.
  await Sentry.startSpan({ name: 'main' }, () =>
    Promise.all([
      Sentry.startSpan({ name: 'run' }, () =>
        runner.run(new Agent({ name: 'Support', handoffs: [returns] }), 'Refund my order'),
      ),
      Sentry.startSpan({ name: 'stream' }, async () => {
        const result = await runner.run(new Agent({ name: 'Support', handoffs: [returns] }), 'Refund my order', {
          stream: true,
        });
        for await (const _event of result) {
          // drain the stream
        }
      }),
      Sentry.startSpan({ name: 'failure' }, async () => {
        try {
          await runner.run(new Agent({ name: 'Support', handoffs: [broken] }), 'Refund my order');
        } catch {
          // expected
        }
      }),
      Sentry.startSpan({ name: 'timeout' }, async () => {
        try {
          const result = await runner.run(slow, 'Refund my order', { stream: true, signal: AbortSignal.timeout(1000) });
          await result.completed;
        } catch {
          // Older versions of the SDK do not reject here.
        }
      }),
    ]),
  );

  server.close();
}

run();
