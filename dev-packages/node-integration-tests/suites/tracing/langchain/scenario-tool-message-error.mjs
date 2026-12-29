import { AIMessage, ToolMessage } from '@langchain/core/messages';
import { tool } from '@langchain/core/tools';
import { ToolNode } from '@langchain/langgraph/prebuilt';
import * as Sentry from '@sentry/node';
import { z } from 'zod';

async function run() {
  await Sentry.startSpan({ op: 'function', name: 'main' }, async () => {
    const failingTool = tool(
      async (_input, config) =>
        new ToolMessage({ status: 'error', content: 'Upstream returned 502', tool_call_id: config.toolCall.id }),
      { name: 'failing_tool', description: 'Reports a failure', schema: z.object({}) },
    );
    const succeedingTool = tool(
      async (_input, config) => new ToolMessage({ content: 'All good', tool_call_id: config.toolCall.id }),
      { name: 'succeeding_tool', description: 'Succeeds', schema: z.object({}) },
    );

    const message = new AIMessage({
      content: '',
      tool_calls: [
        { type: 'tool_call', id: 'call_1', name: 'failing_tool', args: {} },
        { type: 'tool_call', id: 'call_2', name: 'succeeding_tool', args: {} },
      ],
    });

    await new ToolNode([failingTool, succeedingTool]).invoke(
      { messages: [message] },
      { callbacks: [Sentry.createLangChainCallbackHandler()] },
    );
  });

  await Sentry.flush(2000);
}

run();
