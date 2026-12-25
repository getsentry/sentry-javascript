import { tool } from '@langchain/core/tools';
import { END, MessagesAnnotation, START, StateGraph } from '@langchain/langgraph';
import { ToolNode } from '@langchain/langgraph/prebuilt';
import * as Sentry from '@sentry/node';
import { z } from 'zod';

const Category = z.object({
  name: z.string(),
  get children() {
    return z.array(Category);
  },
});

const tools = [
  tool(async ({ city }) => `Sunny in ${city}`, {
    name: 'get_weather',
    description: 'Get the current weather for a given city',
    schema: z.object({ city: z.string() }),
  }),
  tool(async ({ amount }) => `Sent ${amount}`, {
    name: 'send_payment',
    description: 'Send an amount in wei',
    schema: z.object({ amount: z.bigint().default(10n) }),
  }),
  tool(async ({ name }) => `Saved ${name}`, {
    name: 'save_category',
    description: 'Save a category tree',
    schema: Category,
  }),
];

async function run() {
  await Sentry.startSpan({ op: 'function', name: 'main' }, async () => {
    const graph = new StateGraph(MessagesAnnotation)
      .addNode('agent', () => ({ messages: [{ role: 'assistant', content: 'Hello' }] }))
      .addNode('tools', new ToolNode(tools))
      .addEdge(START, 'agent')
      .addConditionalEdges('agent', () => END, ['tools', END])
      .addEdge('tools', 'agent')
      .compile({ name: 'tool_agent' });

    const input = { messages: [{ role: 'user', content: 'Hi' }] };

    await graph.invoke(input);

    for await (const _chunk of await graph.stream(input)) {
      // Read the whole stream
    }
  });
}

run();
