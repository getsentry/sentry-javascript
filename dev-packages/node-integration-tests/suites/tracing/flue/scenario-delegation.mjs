import * as Sentry from '@sentry/node';
import { __flueBindAgentModule, init, instrument, useModel, useSubagent } from '@flue/runtime';
import { start } from '@flue/runtime/node';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';

instrument(Sentry.createFlueInstrumentation());

const faux = fauxProvider({
  provider: 'faux',
  models: [{ id: 'faux-model', cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } }],
});
faux.setResponses([
  fauxAssistantMessage(fauxToolCall('task', { agent: 'reviewer', prompt: 'Review the change.' }, { id: 'call_1' }), {
    stopReason: 'toolUse',
  }),
  fauxAssistantMessage('The change is correct.'),
  fauxAssistantMessage('Review complete.'),
]);

function Lead() {
  useModel('faux/faux-model');
  useSubagent({
    name: 'reviewer',
    description: 'Reviews code.',
    agent: () => 'Check the change for bugs.',
    model: 'faux/faux-model',
  });
  return 'Delegate the review.';
}
__flueBindAgentModule(Lead, { identity: 'Lead' });

await Sentry.startSpan({ name: 'review', op: 'function' }, async () => {
  const flue = await start({ agents: [Lead], providers: [faux.provider] });
  const agent = init(Lead, { id: 'review' });
  await agent.read(await agent.dispatch('Review this change.'));
  await flue[Symbol.asyncDispose]?.();
});

await Sentry.flush(2000);
