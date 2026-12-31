import * as Sentry from '@sentry/node';
import { query } from '@anthropic-ai/claude-agent-sdk';
import express from 'express';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MODEL = 'anthropic/claude-haiku-4.5';

/**
 * Runs one `query()` with the real Claude Code CLI, routed to OpenRouter, in a throwaway home and
 * working directory so no local settings, credentials or history leak into the run.
 */
async function runAgent(prompt, options) {
  const dir = mkdtempSync(join(tmpdir(), 'claude-agent-sdk-e2e-'));
  const home = join(dir, 'home');
  const cwd = join(dir, 'work');
  mkdirSync(home);
  mkdirSync(cwd);
  writeFileSync(join(cwd, 'notes.txt'), 'The secret word is pineapple.\n');

  const env = {
    PATH: process.env.PATH,
    HOME: home,
    CLAUDE_CONFIG_DIR: join(home, '.claude'),
    ANTHROPIC_BASE_URL: 'https://openrouter.ai/api',
    ANTHROPIC_AUTH_TOKEN: process.env.E2E_OPENROUTER_API_KEY,
    ANTHROPIC_API_KEY: '',
    // Claude Code picks other models for background work and subagents; keep them all on OpenRouter's name.
    ANTHROPIC_DEFAULT_HAIKU_MODEL: MODEL,
    ANTHROPIC_DEFAULT_SONNET_MODEL: MODEL,
    ANTHROPIC_DEFAULT_OPUS_MODEL: MODEL,
    CLAUDE_CODE_SUBAGENT_MODEL: MODEL,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_TELEMETRY: '1',
    DISABLE_ERROR_REPORTING: '1',
    DISABLE_AUTOUPDATER: '1',
  };

  try {
    return await Sentry.startNewTrace(async () => {
      const traceId = Sentry.getCurrentScope().getPropagationContext().traceId;
      let result;
      for await (const message of query({
        prompt,
        options: {
          model: MODEL,
          cwd,
          env,
          settingSources: [],
          permissionMode: 'bypassPermissions',
          allowDangerouslySkipPermissions: true,
          stderr: data => console.error(`[claude] ${data}`),
          ...options,
        },
      })) {
        if (message.type === 'result') {
          result = message;
        }
      }
      return {
        traceId,
        sessionId: result?.session_id,
        subtype: result?.subtype,
        numTurns: result?.num_turns,
        costUsd: result?.total_cost_usd,
        result: result?.result,
      };
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const app = express();

app.get('/read-file', async (_req, res) => {
  const run = await runAgent(
    'Use the Read tool exactly once to read the file notes.txt in the current directory, ' +
      'then reply with only the secret word it contains.',
    { tools: ['Read'], allowedTools: ['Read'], maxTurns: 3 },
  );
  await Sentry.flush();
  res.send(run);
});

app.get('/subagent', async (_req, res) => {
  const run = await runAgent(
    'Do not read any file yourself. Use the Agent tool exactly once, with subagent_type "file-reader", ' +
      'to have that subagent read notes.txt in the current directory. Then reply with only the secret word ' +
      'the subagent reported.',
    {
      tools: ['Read', 'Agent'],
      allowedTools: ['Read', 'Agent'],
      maxTurns: 4,
      agents: {
        'file-reader': {
          description: 'Reads one file and reports its content.',
          prompt: 'Use the Read tool exactly once to read the file you are asked about, then reply with its content.',
          tools: ['Read'],
          model: 'inherit',
          maxTurns: 3,
        },
      },
    },
  );
  await Sentry.flush();
  res.send(run);
});

app.listen(3030, () => {
  console.log('Listening on port 3030');
});
