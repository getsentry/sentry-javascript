import * as Sentry from '@sentry/node';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai/providers/faux';
import { createRegistry, Harness } from '@earendil-works/pi-durable';
import { openNodeJsonlStorage } from '@earendil-works/pi-durable/storage/jsonl/node';

const context = BACKGROUND_CONTEXT;

// A request submits an input. The first Harness closes while the model request is in flight, and a
// second Harness on the same storage, opened by another request, runs the input to its answer.
let requestStarted;
const requestInFlight = new Promise(resolve => (requestStarted = resolve));
const faux = fauxProvider({ provider: 'faux', models: [{ id: 'faux-model' }] });
const models = createModels();
models.setProvider(faux.provider);
faux.setResponses([
  async (_transcript, options) => {
    requestStarted();
    await new Promise(resolve => options.signal.addEventListener('abort', resolve));
    return fauxAssistantMessage('partial', { stopReason: 'aborted' });
  },
  fauxAssistantMessage('Done.'),
]);

const registry = createRegistry();
const directory = await mkdtemp(join(tmpdir(), 'pi-durable-propagation-'));
const open = async () => Harness.open(await openNodeJsonlStorage(directory, context), { models, registry }, context);

const first = await open();
const root = await first.root(context, { agent: { model: { provider: 'faux', modelId: 'faux-model' } } });
const submission = await Sentry.withIsolationScope(() =>
  Sentry.startNewTrace(() =>
    Sentry.startSpan({ name: 'submit-request', op: 'http.server' }, () => {
      Sentry.setConversationId('TICKET-1');
      return root.submit({ type: 'input', content: 'Answer slowly.' }, context);
    }),
  ),
);
await requestInFlight;
await first.close(context);

await Sentry.startNewTrace(() =>
  Sentry.startSpan({ name: 'restart-request', op: 'http.server' }, async () => {
    const second = await open();
    await (await second.submission(submission.id, context)).wait(context);
    await second.close(context);
  }),
);
