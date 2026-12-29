import { ChatAnthropic } from '@langchain/anthropic';
import { HumanMessage, ToolMessage } from '@langchain/core/messages';
import { tool } from '@langchain/core/tools';
import { createReactAgent } from '@langchain/langgraph/prebuilt';
import * as Sentry from '@sentry/node';
import express from 'express';
import { z } from 'zod';
import { anthropicMessage, startMockServer } from '@sentry-internal/node-integration-tests';

function startMockAnthropicServer() {
  const app = express();
  app.use(express.json());

  let callCount = 0;
  app.post('/v1/messages', (req, res) => {
    callCount++;
    res.json(
      anthropicMessage(req.body.model, {
        id: `msg_${callCount}`,
        content:
          callCount === 1
            ? [
                { type: 'tool_use', id: 'toolu_1', name: 'failing_tool', input: {} },
                { type: 'tool_use', id: 'toolu_2', name: 'succeeding_tool', input: {} },
              ]
            : 'One of the tools failed.',
        usage: { input_tokens: 20, output_tokens: 10 },
      }),
    );
  });

  return startMockServer(app);
}

async function run() {
  const server = await startMockAnthropicServer();

  await Sentry.startSpan({ op: 'function', name: 'main' }, async () => {
    const llm = new ChatAnthropic({
      model: 'claude-3-5-sonnet-20241022',
      apiKey: 'mock-api-key',
      clientOptions: { baseURL: server.url },
    });
    const failingTool = tool(
      async (_input, config) =>
        new ToolMessage({ status: 'error', content: 'Upstream returned 502', tool_call_id: config.toolCall.id }),
      { name: 'failing_tool', description: 'Reports a failure', schema: z.object({}) },
    );
    const succeedingTool = tool(
      async (_input, config) => new ToolMessage({ content: 'All good', tool_call_id: config.toolCall.id }),
      { name: 'succeeding_tool', description: 'Succeeds', schema: z.object({}) },
    );

    const agent = createReactAgent({ llm, tools: [failingTool, succeedingTool], name: 'tool_assistant' });
    await agent.invoke({ messages: [new HumanMessage('Call both tools')] });
  });

  await Sentry.flush(2000);
  server.close();
}

run();
