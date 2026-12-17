import * as Sentry from '@sentry/node';
import { Agent, OpenAIConversationsSession, OpenAIProvider, Runner } from '@openai/agents';
import { openAiResponse } from '@sentry-internal/node-integration-tests';
import { OpenAI } from 'openai';

const client = new OpenAI({
  apiKey: 'unused',
  fetch: async url => {
    const path = new URL(url).pathname;
    if (path.endsWith('/conversations')) {
      return Response.json({ object: 'conversation', id: 'conv_created' });
    }
    if (path.endsWith('/items')) {
      return Response.json({ object: 'list', data: [], has_more: false });
    }
    return Response.json(openAiResponse('gpt-4.1-mini', { text: 'Hello' }));
  },
});
const runner = new Runner({
  model: 'gpt-4.1-mini',
  modelProvider: new OpenAIProvider({ openAIClient: client }),
  tracingDisabled: true,
});

Sentry.startSpan({ name: 'main' }, async () => {
  await Promise.all([
    runner.run(new Agent({ name: 'Hosted' }), 'Hi', { conversationId: 'conv_first' }),
    runner.run(new Agent({ name: 'Session' }), 'Hi', { session: new OpenAIConversationsSession({ client }) }),
    Sentry.withIsolationScope(() => {
      Sentry.setConversationId('custom-id');
      return runner.run(new Agent({ name: 'Override' }), 'Hi', { session: new OpenAIConversationsSession({ client }) });
    }),
  ]);
  await runner.run(new Agent({ name: 'Unlinked' }), 'Again', { previousResponseId: 'resp_mock456' });
}).then(() => Sentry.flush(2000));
