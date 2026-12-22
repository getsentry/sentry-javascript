import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { Type } from '@earendil-works/pi-ai';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { createRegistry, defineExtension, defineTool, Harness, MemoryStorage } from '@earendil-works/pi-durable';

const context = BACKGROUND_CONTEXT;

// Two agents work on the same ticket, each on its own Harness. The first one delegates to a subagent.
const respond = transcript => {
  const canDelegate = transcript.messages.some(message => JSON.stringify(message.content).includes('Fix the ticket.'));
  return canDelegate && transcript.messages.at(-1).role !== 'toolResult'
    ? fauxAssistantMessage(fauxToolCall('delegate', {}, { id: 'call_delegate' }), { stopReason: 'toolUse' })
    : fauxAssistantMessage('Done.');
};
const faux = fauxProvider({ provider: 'faux', models: [{ id: 'faux-model' }] });
const models = createModels();
models.setProvider(faux.provider);
faux.setResponses(Array.from({ length: 4 }, () => respond));

const registry = createRegistry();
registry.install(
  defineExtension({
    name: 'app',
    tools: [
      defineTool({
        name: 'delegate',
        description: 'Delegates to a subagent.',
        parameters: Type.Object({}),
        execute: async (_args, api, toolContext) => {
          const childId = await api.commit(
            async tx => (await tx.createConversation({ ownership: { kind: 'task', taskId: api.taskId } })).id,
            toolContext,
          );
          const child = await api.conversation(childId, toolContext);
          await (await child.submit({ type: 'input', content: 'Read the code.' }, toolContext)).wait(toolContext);
          return { output: [{ type: 'text', text: 'Read.' }] };
        },
      }),
    ],
  }),
);

const runAgent = async (sentry, content) => {
  const harness = await Harness.open(new MemoryStorage(), { models, registry, sentry }, context);
  const root = await harness.root(context, { agent: { model: { provider: 'faux', modelId: 'faux-model' } } });
  await (await root.submit({ type: 'input', content }, context)).wait(context);
  await harness.close(context);
};

await runAgent(
  { agentName: run => (run.isSubagent ? 'reader' : 'fixer'), conversationId: () => 'TICKET-1' },
  'Fix the ticket.',
);
await runAgent({ agentName: 'reviewer', conversationId: 'TICKET-1' }, 'Review the fix.');
