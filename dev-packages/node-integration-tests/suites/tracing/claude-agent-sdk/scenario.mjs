import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { query } from '@anthropic-ai/claude-agent-sdk';
import * as Sentry from '@sentry/node';
import { anthropicMessageStream, startMockServer, streamSseEvents } from '@sentry-internal/node-integration-tests';
import express from 'express';

const abortController = new AbortController();

let onNativeTrace;
const nativeTrace = new Promise(resolve => (onNativeTrace = resolve));

function subagentCall(id, run_in_background) {
  const input = {
    description: 'Look it up',
    prompt: 'Find the capital in capital.txt',
    subagent_type: 'reader',
    run_in_background,
  };
  return { type: 'tool_use', id, name: 'Agent', input };
}

/** The tools that the mock API calls first, by the prompt that asks for them. */
const TOOL_CALLS = {
  'Use tools': [
    { type: 'tool_use', id: 'read', name: 'Read', input: { file_path: 'capital.txt' } },
    { type: 'tool_use', id: 'read-missing', name: 'Read', input: { file_path: 'missing.txt' } },
  ],
  'Use a subagent': [subagentCall('subagent', false)],
  'Use a background subagent': [subagentCall('background-subagent', true)],
  'Find the capital in capital.txt': [
    { type: 'tool_use', id: 'subagent-read', name: 'Read', input: { file_path: 'capital.txt' } },
  ],
};

function mockAnthropicApi() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.post('/v1/messages', (req, res) => {
    const messages = JSON.stringify(req.body.messages);
    if (messages.includes('Fail please')) {
      res.status(400).json({ type: 'error', error: { type: 'invalid_request_error', message: 'Mock API error' } });
    } else if (messages.includes('Never answer')) {
      abortController.abort();
    } else {
      const toolCalls = Object.entries(TOOL_CALLS).find(([prompt]) => messages.includes(prompt))?.[1];
      const content = toolCalls && !messages.includes('tool_result') ? toolCalls : 'Paris';
      streamSseEvents(
        res,
        anthropicMessageStream(req.body.model, {
          id: randomUUID(),
          content,
          usage: { input_tokens: 10, output_tokens: 7 },
        }),
        { eventNames: true },
      );
    }
  });
  app.post('/api/1/integration/otlp/v1/traces', (_req, res) => {
    res.json({});
    onNativeTrace();
  });
  return app;
}

// Sends all messages at once, so they wait while Claude Code answers the first one.
async function* chat(...questions) {
  for (const content of questions) {
    yield { type: 'user', message: { role: 'user', content }, parent_tool_use_id: null };
  }
}

let onAnswer;

// Waits for each answer before it sends the next message.
async function* conversation(...questions) {
  for await (const message of chat(...questions)) {
    const answer = new Promise(resolve => (onAnswer = resolve));
    yield message;
    await answer;
  }
}

async function run() {
  const server = await startMockServer(mockAnthropicApi());
  // The CLI must not read or change the settings of the user who runs the tests.
  const home = mkdtempSync(join(tmpdir(), 'claude-agent-sdk-'));
  writeFileSync(join(home, 'capital.txt'), 'Paris');
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    CLAUDE_CONFIG_DIR: home,
    ANTHROPIC_API_KEY: 'mock-api-key',
    ANTHROPIC_BASE_URL: server.url,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  };

  async function runAgent(name, prompt, options) {
    await Sentry.startSpan({ name }, async () => {
      const messages = [];
      try {
        for await (const message of query({
          prompt,
          options: { cwd: home, env, model: 'claude-haiku-5-5', settingSources: [], title: 'Test', ...options },
        })) {
          messages.push(message.status ?? message.subtype ?? message.type);
          if (message.type === 'result') {
            Sentry.getActiveSpan().setAttribute('app.result', message.result);
            Sentry.getActiveSpan().setAttribute('app.messages', messages.join(' '));
            onAnswer?.();
          }
        }
      } catch (error) {
        Sentry.getActiveSpan().setAttribute('app.error', error.message);
      }
    });
  }

  await Sentry.startSpan({ name: 'main' }, async () => {
    await runAgent('success', 'What is the capital of France?', {
      systemPrompt: 'You are a geography teacher.',
      hooks: {
        UserPromptSubmit: [{ hooks: [async () => Sentry.startSpan({ name: 'app hook' }, () => ({}))] }],
      },
    });
    await runAgent('partial messages', 'What is the capital of France?', { includePartialMessages: true });
    await runAgent('tools', 'Use tools', { allowedTools: ['Read'] });
    const withSubagent = {
      allowedTools: ['Agent', 'Read'],
      agents: { reader: { description: 'Reads files', prompt: 'You read files.', tools: ['Read'] } },
    };
    await Sentry.withIsolationScope(() => {
      Sentry.setConversationId('set-by-app');
      return runAgent('subagent', 'Use a subagent', withSubagent);
    });
    await runAgent('background subagent', 'Use a background subagent', withSubagent);
    await runAgent('chat', chat('First question', 'Second question'), {
      hooks: { Stop: [{ hooks: [async () => Sentry.startSpan({ name: 'chat hook' }, () => ({}))] }] },
    });
    await runAgent('cleared chat', conversation('First question', '/clear', 'Second question'));
    await runAgent('compacted chat', conversation('First question', 'Second question', '/compact', 'Third question'));
    await runAgent('error', 'Fail please');
    await Sentry.withIsolationScope(() => {
      Sentry.setConversationId('set-by-app');
      return runAgent('app conversation', 'What is the capital of France?');
    });
    await runAgent('aborted', 'Never answer', { abortController });
    await runAgent('native telemetry', 'What is the capital of France?', {
      env: { ...env, CLAUDE_CODE_ENABLE_TELEMETRY: '1', CLAUDE_CODE_ENHANCED_TELEMETRY_BETA: '1' },
      settings: {
        env: {
          OTEL_TRACES_EXPORTER: 'otlp',
          OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json',
          OTEL_EXPORTER_OTLP_ENDPOINT: `${server.url}/api/1/integration/otlp`,
        },
      },
    });
    await nativeTrace;
  });

  await Sentry.flush(2000);
  server.close();
  rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  // The mock API never answers the aborted request.
  process.exit();
}

run();
