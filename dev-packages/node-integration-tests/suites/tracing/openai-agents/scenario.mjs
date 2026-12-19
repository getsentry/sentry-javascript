import { rejects } from 'node:assert/strict';
import * as Sentry from '@sentry/node';
import { Agent, MemorySession, OpenAIProvider, Runner, tool } from '@openai/agents';
import { OpenAI } from 'openai';
import { z } from 'zod';

// Only the model replies are fixed. The SDK performs the handoff and catches the failed tool.
const outage = process.env.PROVIDER_ERROR === 'true';
const stream = process.env.AGENT_STREAM === 'true';
const calls = [
  ['transfer_to_Returns'],
  ['check_order'],
  ['lookup_order', 'lookup_stock', 'lookup_price'],
  null,
  ['refund_order'],
];
const client = new OpenAI({
  apiKey: 'unused',
  maxRetries: 0,
  fetch: async (_url, options) => {
    if (outage) {
      return Response.json({ error: { message: 'Provider unavailable' } }, { status: 500 });
    }
    const names = calls.shift();
    const message = names
      ? {
          role: 'assistant',
          content: null,
          tool_calls: names.map((name, index) => ({
            index,
            id: `call_${name}`,
            type: 'function',
            function: { name, arguments: name === 'check_order' ? '{"input":"Check order"}' : '{}' },
          })),
        }
      : { role: 'assistant', content: 'Unable to record the refund.' };
    const base = { id: 'chatcmpl-test', created: 1, model: 'gpt-4.1-mini' };
    const finish = names ? 'tool_calls' : 'stop';
    if (JSON.parse(options.body).stream) {
      const chunk = (delta, finish_reason) => {
        const data = { ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] };
        return `data: ${JSON.stringify(data)}\n\n`;
      };
      return new Response(`${chunk(message, null) + chunk({}, finish)}data: [DONE]\n\n`, {
        headers: { 'Content-Type': 'text/event-stream' },
      });
    }
    return Response.json({
      ...base,
      object: 'chat.completion',
      choices: [{ index: 0, message, finish_reason: finish }],
    });
  },
});

const refund = tool({
  name: 'refund_order',
  description: 'Record the refund',
  parameters: z.object({}),
  execute() {
    return Sentry.startSpan({ name: 'INSERT INTO refunds' }, () => {
      throw new Error('Missing column');
    });
  },
});
const lookup = tool({
  name: 'lookup_order',
  description: 'Look up the order',
  parameters: z.object({}),
  timeoutMs: 5,
  execute: () => new Promise(() => {}),
});
const inventory = {
  parameters: z.object({}),
  timeoutMs: 5,
  timeoutErrorFunction: async () => 'Unavailable',
};
const stock = tool({
  ...inventory,
  name: 'lookup_stock',
  description: 'Check stock',
  execute: () => new Promise(() => {}),
});
const price = tool({
  ...inventory,
  name: 'lookup_price',
  description: 'Check the price',
  execute: () => 'Unavailable',
});
const orders = new Agent({ name: 'Orders', tools: [lookup, stock, price] });
const check = orders.asTool({
  toolName: 'check_order',
  toolDescription: 'Ask the orders agent',
  runConfig: { workflowName: 'Order lookup', tracingDisabled: true },
});
const returns = new Agent({ name: 'Returns', tools: [check, refund] });
const support = new Agent({ name: 'Support', handoffs: [returns] });
const runner = new Runner({
  workflowName: 'Customer service',
  model: 'gpt-4.1-mini',
  modelProvider: new OpenAIProvider({ openAIClient: client, useResponses: false }),
  tracingDisabled: true,
});

Sentry.startSpan({ name: 'main' }, async () => {
  const session = new MemorySession({ sessionId: 'refund-1' });
  async function run() {
    const result = await runner.run(support, 'Refund my order', { stream, session });
    if (stream) {
      await result.completed;
    }
  }
  if (outage) {
    await rejects(run, /Provider unavailable/);
  } else {
    await run();
  }
}).then(() => Sentry.flush(2000));
