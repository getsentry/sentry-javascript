import * as Sentry from '@sentry/node';
import { run as chat } from './scenario.mjs';
import { run as tools } from './scenario-tools.mjs';
import { run as conversation } from './scenario-conversation-id.mjs';

async function run() {
  const scenarios = { chat, tools, conversation };
  for (const name of process.env.LANGCHAIN_SCENARIOS.split(',')) {
    await Sentry.startNewTrace(() => scenarios[name](name));
  }
}

run();
