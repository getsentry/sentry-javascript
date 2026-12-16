import * as Sentry from '@sentry/node';
import { run as chat } from './scenario-chat.mjs';
import { run as embeddings } from './scenario-embeddings.mjs';
import { run as agents } from './scenario-agents.mjs';
import { run as parse } from './scenario-parse.mjs';
import { run as tools } from './scenario-tools.mjs';

async function run() {
  const scenarios = { chat, embeddings, agents, parse, tools };
  for (const name of process.env.MISTRAL_SCENARIOS.split(',')) {
    await Sentry.startNewTrace(() => scenarios[name](name));
  }
}

run();
