import { Agent, OpenAIProvider, Runner, tool } from '@openai/agents';
import * as Sentry from '@sentry/node';
import express from 'express';
import { openAiResponse, startMockServer, streamSseEvents } from '@sentry-internal/node-integration-tests';
import { z } from 'zod';

function startMockApi() {
  const app = express();
  app.use(express.json());

  app.post('/responses', (req, res) => {
    const { input, model, stream, tools } = req.body;

    if (model === 'error-model') {
      // 400 is not retried by the SDK.
      res.status(400).json({ error: { message: 'Provider unavailable' } });
      return;
    }

    const response = openAiResponse(model, { text: 'Your order is refunded.' });
    if (tools.length && !input.some(item => item.type === 'function_call_output')) {
      response.output = tools.map(({ name }) => ({
        type: 'function_call',
        id: `fc_${name}`,
        call_id: `call_${name}`,
        name,
        arguments: name.startsWith('transfer_to_') ? '{}' : '{"input":"Order 42"}',
        status: 'completed',
      }));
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
  const runner = new Runner({
    workflowName: 'Customer service',
    groupId: 'group-of-runner',
    model: 'gpt-4.1-mini',
    modelProvider: new OpenAIProvider({ apiKey: 'mock-api-key', baseURL: server.url }),
    // The Agents SDK does not call its trace processors then, and our spans must not depend on them.
    tracingDisabled: true,
  });

  const findOrder = tool({
    name: 'find_order',
    description: 'Finds an order.',
    parameters: z.object({ input: z.string() }),
    execute: () => Sentry.startSpan({ name: 'SELECT order', op: 'db' }, () => ({ paid: 'Order 42' })),
  });
  const findCustomer = tool({
    name: 'find_customer',
    description: 'Finds a customer.',
    parameters: z.object({ input: z.string() }),
    execute: ({ input }) => {
      throw new TypeError(`No customer for ${input}`);
    },
  });
  const findInvoice = tool({
    name: 'find_invoice',
    description: 'Finds an invoice.',
    parameters: z.object({ input: z.string() }),
    timeoutMs: 10,
    execute: () => new Promise(() => {}),
  });
  const cancelOrder = tool({
    name: 'cancel_order',
    description: 'Cancels an order.',
    parameters: z.object({ input: z.string() }),
    errorFunction: null,
    execute: ({ input }) => {
      throw new Error(`Cannot cancel ${input}`);
    },
  });
  const refundOrder = tool({
    name: 'refund_order',
    description: 'Refunds an order.',
    parameters: z.object({ input: z.string() }),
    needsApproval: true,
    execute: () => 'Refunded',
  });
  const askReturns = returns.asTool({ toolName: 'ask_returns', toolDescription: 'Asks about returns.' });

  await Sentry.startSpan({ name: 'main' }, async () => {
    // These two must not create an issue. They run before the others, so an issue of theirs would be the first one.
    await Sentry.startSpan({ name: 'fatal-tool' }, async () => {
      try {
        await runner.run(new Agent({ name: 'Shop', tools: [cancelOrder] }), 'Cancel my order');
      } catch {
        // expected
      }
    });
    await Sentry.startSpan({ name: 'slow-tool' }, () =>
      runner.run(new Agent({ name: 'Shop', tools: [findInvoice] }), 'Refund my order'),
    );

    // The runs share a runner and overlap, so a handoff in one must not move the calls of another.
    await Promise.all([
      Sentry.startSpan({ name: 'run' }, () =>
        runner.run(new Agent({ name: 'Support', handoffs: [returns] }), 'Refund my order'),
      ),
      Sentry.startSpan({ name: 'stream' }, async () => {
        const result = await runner.run(new Agent({ name: 'Support', handoffs: [returns] }), 'Refund my order', {
          stream: true,
          conversationId: 'conversation-of-run',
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
      Sentry.startSpan({ name: 'resumed' }, async () => {
        const agent = new Agent({ name: 'Shop', tools: [refundOrder] });
        const { interruptions, state } = await runner.run(agent, 'Refund my order', {
          conversationId: 'conversation-of-run',
        });
        interruptions.forEach(interruption => state.approve(interruption));
        await runner.run(agent, state);
      }),
      Sentry.withIsolationScope(() => {
        Sentry.setConversationId('set-by-app');
        return Sentry.startSpan({ name: 'tools' }, () =>
          runner.run(new Agent({ name: 'Shop', tools: [findOrder, askReturns] }), 'Refund my order'),
        );
      }),
      // The Agents SDK tells the model about the failed tool, so this run succeeds.
      Sentry.startSpan({ name: 'failed-tool' }, () =>
        runner.run(new Agent({ name: 'Shop', tools: [findCustomer] }), 'Refund my order'),
      ),
    ]);
  });

  server.close();
}

run();
