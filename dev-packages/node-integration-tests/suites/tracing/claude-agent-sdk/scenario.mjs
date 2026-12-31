import * as Sentry from '@sentry/node';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startMockAnthropicApi } from '../mock-anthropic-api.mjs';

const SESSION_ID = '00000000-0000-4000-8000-000000000001';
const FORK_SESSION_ID = '00000000-0000-4000-8000-000000000002';
const CONTINUED_TRACE_ID = '12312012123120121231201212312012';
const CONTINUED_PARENT_SPAN_ID = '1121201211212012';

const usage = (input, output, cacheRead = 0, cacheCreation = 0) => ({
  input_tokens: input,
  output_tokens: output,
  cache_read_input_tokens: cacheRead,
  cache_creation_input_tokens: cacheCreation,
});
const toolUse = (id, name, input) => ({ type: 'tool_use', id, name, input });

// What each scripted conversation answers, by `query()` shape. `ctx.id` prefixes message and tool ids.
const TEXT = {
  prompt: 'Reply with exactly: hi',
  script: ({ id }) => ({ main: [{ id: `msg_${id}_1`, content: 'hi', usage: usage(100, 4, 900, 100) }] }),
};
const ONE_TOOL = {
  prompt: 'Use the Read tool to read a.txt, then reply with only its first word.',
  script: ({ id, path }) => ({
    main: [
      {
        id: `msg_${id}_1`,
        content: [toolUse(`toolu_${id}`, 'Read', { file_path: path('a.txt') })],
        usage: usage(120, 30, 1000, 200),
      },
      { id: `msg_${id}_2`, content: 'apple', usage: usage(160, 5, 1200) },
    ],
  }),
};
const PARALLEL_TOOLS = {
  prompt: 'Use the Read tool on a.txt and b.txt at the same time, then reply with both first words.',
  script: ({ id, path }) => ({
    main: [
      {
        id: `msg_${id}_1`,
        content: [
          toolUse(`toolu_${id}_a`, 'Read', { file_path: path('a.txt') }),
          toolUse(`toolu_${id}_b`, 'Read', { file_path: path('b.txt') }),
        ],
        usage: usage(130, 60),
      },
      { id: `msg_${id}_2`, content: 'apple banana', usage: usage(200, 8) },
    ],
  }),
};
// The second model call hangs, so the run is still going when the app stops it.
const READ_THEN_HANG = {
  prompt: 'Use the Read tool to read a.txt, then b.txt.',
  script: ({ id, path }) => ({
    main: [
      {
        id: `msg_${id}_1`,
        content: [toolUse(`toolu_${id}`, 'Read', { file_path: path('a.txt') })],
        usage: usage(120, 30),
      },
      { id: `msg_${id}_2`, content: 'unused', usage: usage(1, 1), stall: true },
    ],
  }),
};
const STREAMING_INPUT = {
  prompt: ['Reply with exactly: one', 'Use the Read tool on a.txt and reply with its first word.'],
  script: ({ id, path }) => ({
    main: [
      { id: `msg_${id}_1`, content: 'one', usage: usage(100, 3) },
      {
        id: `msg_${id}_2`,
        content: [toolUse(`toolu_${id}`, 'Read', { file_path: path('a.txt') })],
        usage: usage(130, 30),
      },
      { id: `msg_${id}_3`, content: 'apple', usage: usage(170, 5) },
    ],
  }),
};

const FAILING_SECOND_TURN = {
  prompt: ['Reply with exactly: one', 'Reply with exactly: two'],
  script: ({ id }) => ({
    main: [
      { id: `msg_${id}_1`, content: 'one', usage: usage(100, 3) },
      { id: `msg_${id}_2`, error: true },
    ],
  }),
};

function userHooks(calls) {
  const hook = event => [
    {
      hooks: [
        async (_input, toolUseID) => {
          calls.push(`${event} ${toolUseID}`);
          return {};
        },
      ],
    },
  ];
  return { PreToolUse: hook('PreToolUse'), PostToolUse: hook('PostToolUse') };
}

/** Hooks that start a span, to show where app hooks run. */
function spanHooks(id) {
  return {
    PreToolUse: [
      {
        hooks: [
          async () => {
            Sentry.startSpan({ name: `app hook ${id}`, op: 'test' }, () => {});
            return {};
          },
        ],
      },
    ],
  };
}

/**
 * Spawns the CLI like the SDK does, and records its flags and the SDK's answers to its control
 * requests. Without `canUseTool` or MCP servers, those are all hook callback answers.
 */
function tappedSpawn(tap) {
  return ({ command, args, cwd, env, signal }) => {
    tap.args = args;
    const child = spawn(command, args, { cwd, env, signal, stdio: ['pipe', 'pipe', 'ignore'] });
    const write = child.stdin.write.bind(child.stdin);
    child.stdin.write = (chunk, ...rest) => {
      for (const line of String(chunk).split('\n')) {
        if (!line.trim()) continue;
        const message = JSON.parse(line);
        if (message.type === 'control_response') tap.hookResponses.push(message.response.response);
      }
      return write(chunk, ...rest);
    };
    return child;
  };
}

function messageType(message) {
  if (message.type !== 'system') return message.type;
  return message.subtype === 'status' ? `system/status:${message.status}` : `system/${message.subtype}`;
}

function createDirs() {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'claude-agent-sdk-cwd-')));
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'claude-agent-sdk-home-')));
  writeFileSync(join(cwd, 'a.txt'), 'apple\n');
  writeFileSync(join(cwd, 'b.txt'), 'banana\n');
  return {
    cwd,
    home,
    remove: async () => {
      // A stopped CLI can still write to its config directory while it exits.
      const options = { recursive: true, force: true, maxRetries: 10, retryDelay: 100 };
      await rm(cwd, options);
      await rm(home, options);
    },
  };
}

function promptOf(spec, afterTurn) {
  if (typeof spec.prompt === 'string') return spec.prompt;
  return (async function* () {
    for (const [index, content] of spec.prompt.entries()) {
      if (index > 0) await afterTurn();
      yield { type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, session_id: '' };
    }
    // Stays open, like a chat. Once it ends, 0.2.x closes the CLI's input after the next result, and hooks need it.
    await new Promise(() => {});
  })();
}

/**
 * Runs one `query()` through the real Claude Code CLI the SDK installed, against a mock Anthropic API
 * scripted by `spec`. `id` prefixes the scripted message and tool ids.
 */
async function runRealCli(id, spec, run = {}) {
  const {
    options = {},
    consume = 'for-await',
    withUserHooks = false,
    withAppSpans = false,
    tap: withTap = false,
    abortInPreToolUse = false,
    breakAfter,
    betweenTurns,
    interruptOnRequest,
    queryFn = query,
  } = run;
  const dirs = run.dirs ?? createDirs();
  const { cwd, home } = dirs;
  const api = await startMockAnthropicApi(spec.script({ id, path: file => join(cwd, file) }));

  const userHookCalls = [];
  const tap = { args: [], hookResponses: [] };
  const abortController = abortInPreToolUse ? new AbortController() : undefined;
  let releaseTurn;
  const types = [];
  let sessionId;
  let error;
  try {
    const q = queryFn({
      prompt: promptOf(spec, async () => {
        await new Promise(resolve => (releaseTurn = resolve));
        await betweenTurns?.(q);
      }),
      options: {
        cwd,
        model: 'claude-haiku-5-5',
        sessionId: SESSION_ID,
        settingSources: [],
        // The SDK looks for the CLI next to `import.meta.url`, which in the Bun-bundled scenario is
        // the bundle's. Elsewhere the SDK's own lookup stays under test.
        ...(process.versions.bun && {
          pathToClaudeCodeExecutable: join(
            process.env.CLAUDE_AGENT_SDK_DIR,
            'node_modules/@anthropic-ai',
            `claude-agent-sdk-${process.platform}-${process.arch}`,
            'claude',
          ),
        }),
        ...(withTap && { spawnClaudeCodeProcess: tappedSpawn(tap) }),
        ...(withUserHooks && { hooks: userHooks(userHookCalls) }),
        ...(withAppSpans && { hooks: spanHooks(id) }),
        // Aborts while the CLI waits on the hook, before the tool runs.
        ...(abortController && {
          abortController,
          hooks: {
            PreToolUse: [
              {
                hooks: [
                  async () => {
                    abortController.abort();
                    return {};
                  },
                ],
              },
            ],
          },
        }),
        // Only what the CLI needs: none of the user's config, login or keys.
        env: {
          PATH: process.env.PATH,
          HOME: home,
          CLAUDE_CONFIG_DIR: join(home, '.claude'),
          ANTHROPIC_BASE_URL: api.url,
          ANTHROPIC_API_KEY: 'sk-ant-mock',
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          DISABLE_TELEMETRY: '1',
          DISABLE_ERROR_REPORTING: '1',
          DISABLE_AUTOUPDATER: '1',
          // 0.2.x checks its metrics opt-out at api.anthropic.com whatever the base URL. The mock refuses
          // the proxy's CONNECT, so that call fails without leaving the machine.
          HTTPS_PROXY: api.url,
          HTTP_PROXY: api.url,
          NO_PROXY: 'localhost,127.0.0.1',
        },
        ...options,
      },
    });
    if (interruptOnRequest) {
      api.requested(...interruptOnRequest).then(() => q.interrupt());
    }

    let results = 0;
    // Returns true to stop reading.
    const onMessage = message => {
      types.push(messageType(message));
      if (message.type === 'system' && message.subtype === 'init') sessionId = message.session_id;
      if (message.type === 'assistant') {
        if (withAppSpans) Sentry.startSpan({ name: `app read ${message.message.id}`, op: 'test' }, () => {});
      }
      if (message.type === 'result') {
        results++;
        releaseTurn?.();
        return typeof spec.prompt !== 'string' && results === spec.prompt.length;
      }
      return breakAfter === message.type;
    };
    if (consume === 'next') {
      for (;;) {
        const result = await q.next();
        if (result.done) break;
        onMessage(result.value);
      }
    } else {
      for await (const message of q) {
        if (onMessage(message)) break;
      }
    }
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  } finally {
    api.close();
    if (!run.dirs) await dirs.remove();
  }
  return {
    prompt: spec.prompt,
    types: types.filter(type => type !== 'stream_event'),
    streamEvents: types.filter(type => type === 'stream_event').length,
    error,
    sessionId,
    cwd,
    requests: api.requests,
    userHookCalls,
    partialFlag: tap.args.includes('--include-partial-messages'),
    hookResponses: tap.hookResponses,
  };
}

/** A first run in `dirs` that leaves a session to resume. Untraced, so it adds no spans. */
async function seedSession(dirs) {
  await Sentry.suppressTracing(() => runRealCli('seed', TEXT, { dirs }));
}

async function runOnSession(id, options) {
  const dirs = createDirs();
  try {
    await seedSession(dirs);
    return await runRealCli(id, TEXT, { dirs, options });
  } finally {
    await dirs.remove();
  }
}

/** Runs `fn` under a span named after the scenario, and records what the app saw on that span. */
async function scenario(name, fn) {
  const capturedBefore = globalThis.capturedErrors.length;
  // Its own trace, so the test can tell the scenarios apart.
  await Sentry.startNewTrace(() =>
    Sentry.startSpan({ name: `scenario ${name}`, op: 'test' }, async span => {
      const outcome = await fn();
      // Error events reach `beforeSend` asynchronously.
      await new Promise(resolve => setTimeout(resolve, 10));
      span.setAttribute(
        'test.outcome',
        JSON.stringify({ ...outcome, captured: globalThis.capturedErrors.slice(capturedBefore) }),
      );
    }),
  );
}

const SCENARIOS = {
  text: () => runRealCli('text', TEXT),
  'one-tool': () => runRealCli('one_tool', ONE_TOOL),
  'parallel-tools': () => runRealCli('parallel_tools', PARALLEL_TOOLS),
  break: () => runRealCli('break', TEXT, { breakAfter: 'assistant' }),
  interrupt: () => runRealCli('interrupt', READ_THEN_HANG, { interruptOnRequest: ['main', 2] }),
  abort: () => runRealCli('abort', READ_THEN_HANG, { abortInPreToolUse: true }),
  'streaming-input': () => runRealCli('streaming_input', STREAMING_INPUT),
  'set-model': () =>
    runRealCli('set_model', STREAMING_INPUT, {
      betweenTurns: q => q.setModel('claude-sonnet-5-5'),
    }),
  'idle-interrupt': () => runRealCli('idle_interrupt', FAILING_SECOND_TURN, { betweenTurns: q => q.interrupt() }),
  next: () => runRealCli('next', ONE_TOOL, { consume: 'next' }),
  'user-hooks': () => runRealCli('user_hooks', ONE_TOOL, { withUserHooks: true, tap: true }),
  'user-partial-messages': () =>
    runRealCli('user_partial', ONE_TOOL, { withUserHooks: true, options: { includePartialMessages: true } }),
  'user-no-partial-messages': () =>
    runRealCli('user_no_partial', ONE_TOOL, { tap: true, options: { includePartialMessages: false } }),
  'tapped-one-tool': () => runRealCli('one_tool', ONE_TOOL, { tap: true }),
  resume: () => runOnSession('resume', { resume: SESSION_ID, sessionId: undefined }),
  continue: () => runOnSession('continue', { continue: true, sessionId: undefined }),
  fork: () => runOnSession('fork', { resume: SESSION_ID, forkSession: true, sessionId: FORK_SESSION_ID }),
  // The tool call of the streamed prompt is in its second turn.
  'app-spans': async () => {
    const outcomes = await Promise.all([
      runRealCli('app_spans_streaming', STREAMING_INPUT, { withAppSpans: true }),
      runRealCli('app_spans_one_tool', ONE_TOOL, { withAppSpans: true }),
    ]);
    return { types: outcomes.map(outcome => outcome.types), requests: outcomes.flatMap(outcome => outcome.requests) };
  },
  concurrent: async () => {
    const outcomes = await Promise.all([
      runRealCli('concurrent_one_tool', ONE_TOOL),
      runRealCli('concurrent_parallel', PARALLEL_TOOLS),
    ]);
    return { types: outcomes.map(outcome => outcome.types), requests: outcomes.flatMap(outcome => outcome.requests) };
  },
  core: async () => {
    // `/core` only exists from 0.3.282, so it cannot be a static import here. Inside `try`, Bun's
    // bundler still builds the scenario for older versions.
    let core;
    try {
      core = await import('@anthropic-ai/claude-agent-sdk/core');
    } catch (error) {
      throw new Error('Cannot import @anthropic-ai/claude-agent-sdk/core', { cause: error });
    }
    return runRealCli('core', ONE_TOOL, { queryFn: core.query });
  },
  'sync-throw': () => {
    try {
      // The SDK rejects this combination before it returns the `Query`.
      // With a CLI path, 0.2.x does not look for the CLI first, which fails in a bundled scenario.
      query({
        prompt: 'Hi',
        options: { sessionStore: {}, persistSession: false, pathToClaudeCodeExecutable: 'claude' },
      });
      return { error: undefined };
    } catch (e) {
      return { error: e instanceof Error ? e.message.slice(0, 60) : String(e) };
    }
  },
};

// Each test runs only the scenarios it asserts on.
for (const name of process.env.CLAUDE_AGENT_SDK_SCENARIOS.split(',')) {
  if (name === 'top-level') {
    // No active span: each query starts its own trace.
    await runRealCli('top_level_text', TEXT);
    await runRealCli('top_level_one_tool', ONE_TOOL);
    await runRealCli('top_level_streaming', STREAMING_INPUT);
  } else if (name === 'continue-trace') {
    await Sentry.continueTrace(
      { sentryTrace: `${CONTINUED_TRACE_ID}-${CONTINUED_PARENT_SPAN_ID}-1`, baggage: 'sentry-release=1.0' },
      () => runRealCli('continued', PARALLEL_TOOLS),
    );
  } else {
    await scenario(name, SCENARIOS[name]);
  }
}
