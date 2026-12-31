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
const agentCall = (id, prompt, runInBackground) =>
  toolUse(id, 'Agent', {
    description: 'Read a file',
    prompt,
    subagent_type: 'general-purpose',
    run_in_background: runInBackground,
  });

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
const TOOL_FAILURE = {
  prompt: 'Use the Read tool to read missing.txt.',
  script: ({ id, path }) => ({
    main: [
      {
        id: `msg_${id}_1`,
        content: [toolUse(`toolu_${id}`, 'Read', { file_path: path('missing.txt') })],
        usage: usage(120, 30),
      },
      { id: `msg_${id}_2`, content: 'It does not exist.', usage: usage(170, 6) },
    ],
  }),
};
// Claude Code rejects input that fails the tool's schema before any hook runs.
const INVALID_INPUT = {
  prompt: 'Use the Read tool on a.txt.',
  script: ({ id }) => ({
    main: [
      { id: `msg_${id}_1`, content: [toolUse(`toolu_${id}`, 'Read', { path: 'a.txt' })], usage: usage(120, 30) },
      { id: `msg_${id}_2`, content: 'The call failed.', usage: usage(170, 6) },
    ],
  }),
};
const denied = (tool, input) => ({
  prompt: `Use the ${tool} tool, then reply in five words or fewer.`,
  script: ({ id, path }) => ({
    main: [
      { id: `msg_${id}_1`, content: [toolUse(`toolu_${id}`, tool, input(path))], usage: usage(120, 40) },
      { id: `msg_${id}_2`, content: 'I was not allowed.', usage: usage(180, 7) },
    ],
  }),
});
const WRITE_DENIED = denied('Write', path => ({ file_path: path('out.txt'), content: 'hi' }));
const FOREGROUND_SUBAGENT = {
  prompt: 'Use a general-purpose subagent in the foreground to read a.txt, then reply with its first word.',
  script: ({ id, path }) => ({
    main: [
      {
        id: `msg_${id}_1`,
        content: [agentCall(`toolu_${id}_agent`, 'Read a.txt and return its first word.', false)],
        usage: usage(150, 50),
      },
      { id: `msg_${id}_3`, content: 'apple', usage: usage(260, 6) },
    ],
    subagent: [
      {
        id: `msg_${id}_2`,
        content: [toolUse(`toolu_${id}_read`, 'Read', { file_path: path('a.txt') })],
        usage: usage(90, 20),
      },
      { id: `msg_${id}_4`, content: 'apple', usage: usage(110, 3) },
    ],
  }),
};
const BACKGROUND_SUBAGENT = {
  prompt: 'Use a general-purpose subagent in the background to read b.txt, then reply with its first word.',
  script: ({ id, path, seen }) => ({
    main: [
      {
        id: `msg_${id}_1`,
        content: [agentCall(`toolu_${id}_agent`, 'Read b.txt and return its first word.', true)],
        usage: usage(150, 50),
      },
      { id: `msg_${id}_3`, content: 'Waiting for the subagent.', usage: usage(240, 9) },
      { id: `msg_${id}_5`, content: 'banana', usage: usage(300, 5) },
    ],
    subagent: [
      {
        id: `msg_${id}_2`,
        content: [toolUse(`toolu_${id}_read`, 'Read', { file_path: path('b.txt') })],
        usage: usage(90, 20),
      },
      // Finishes only after the main agent answered, so the subagent outlives that turn.
      {
        id: `msg_${id}_4`,
        content: 'banana',
        usage: usage(110, 3),
        before: () => seen(`msg_${id}_3`).then(() => new Promise(resolve => setTimeout(resolve, 100))),
      },
    ],
  }),
};
// The subagent may make one call, and that call requests a tool.
const SUBAGENT_TURN_LIMIT = {
  prompt: 'Use the reader subagent to read a.txt, then reply with its first word.',
  script: ({ id, path }) => ({
    main: [
      {
        id: `msg_${id}_1`,
        content: [
          toolUse(`toolu_${id}_agent`, 'Agent', {
            description: 'Read a file',
            prompt: 'Read a.txt.',
            subagent_type: 'reader',
            run_in_background: false,
          }),
        ],
        usage: usage(150, 50),
      },
      { id: `msg_${id}_3`, content: 'It stopped.', usage: usage(260, 6) },
    ],
    subagent: [
      {
        id: `msg_${id}_2`,
        content: [toolUse(`toolu_${id}_read`, 'Read', { file_path: path('a.txt') })],
        usage: usage(90, 20),
      },
    ],
  }),
};
const RESUMED_SUBAGENT = {
  prompt: 'Use a general-purpose subagent to read a.txt, then ask the same subagent to read b.txt.',
  script: ({ id, path, seen, task }) => ({
    main: [
      {
        id: `msg_${id}_1`,
        content: [agentCall(`toolu_${id}_agent`, 'Read a.txt.', false)],
        usage: usage(150, 50),
      },
      {
        id: `msg_${id}_3`,
        // The CLI makes up the id of the subagent.
        get content() {
          return [
            toolUse(`toolu_${id}_send`, 'SendMessage', { to: task.id, summary: 'Read b.txt', message: 'Read b.txt.' }),
          ];
        },
        usage: usage(200, 30),
      },
      { id: `msg_${id}_4`, content: 'Waiting for the subagent.', usage: usage(240, 9) },
      { id: `msg_${id}_7`, content: 'banana', usage: usage(300, 5) },
    ],
    subagent: [
      { id: `msg_${id}_2`, content: 'apple', usage: usage(90, 20) },
      {
        id: `msg_${id}_5`,
        content: [toolUse(`toolu_${id}_read`, 'Read', { file_path: path('b.txt') })],
        usage: usage(110, 20),
        before: () => seen(`msg_${id}_4`),
      },
      { id: `msg_${id}_6`, content: 'banana', usage: usage(130, 3) },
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

function userHooks(calls, posted) {
  const hook = event => [
    {
      hooks: [
        async (input, toolUseID) => {
          calls.push(`${event} ${toolUseID}`);
          if (event === 'PostToolUse')
            posted.push({ tool_input: input.tool_input, tool_response: input.tool_response });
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

function promptOf(spec, afterTurn, queued) {
  if (typeof spec.prompt === 'string') return spec.prompt;
  return (async function* () {
    for (const [index, content] of spec.prompt.entries()) {
      if (index > 0 && !queued) await afterTurn();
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
    queued = false,
    pauseAfter,
    betweenTurns,
    interruptOnRequest,
    queryFn = query,
  } = run;
  const dirs = run.dirs ?? createDirs();
  const { cwd, home } = dirs;
  const seenIds = new Map();
  const seen = messageId => {
    if (!seenIds.has(messageId)) {
      let resolve;
      seenIds.set(messageId, Object.assign(new Promise(r => (resolve = r)), { resolve }));
    }
    return seenIds.get(messageId);
  };
  const task = {};
  const api = await startMockAnthropicApi(spec.script({ id, path: file => join(cwd, file), seen, task }));

  const userHookCalls = [];
  const userPostToolUse = [];
  const tap = { args: [], hookResponses: [] };
  const abortController = abortInPreToolUse ? new AbortController() : undefined;
  let releaseTurn;
  const types = [];
  let sessionId;
  let error;
  try {
    const q = queryFn({
      prompt: promptOf(
        spec,
        async () => {
          await new Promise(resolve => (releaseTurn = resolve));
          await betweenTurns?.(q);
        },
        queued,
      ),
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
        ...(withUserHooks && { hooks: userHooks(userHookCalls, userPostToolUse) }),
        ...(withAppSpans && { hooks: spanHooks(id) }),
        // Aborts while the CLI waits on the hook, before the tool runs.
        ...(abortController && {
          abortController,
          hooks: {
            PreToolUse: [
              {
                hooks: [
                  async () => {
                    // The CLI calls the integration's PreToolUse hook alongside; let it run first.
                    await new Promise(resolve => setTimeout(resolve, 50));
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
      if (message.subtype === 'task_started') task.id = message.task_id;
      if (message.type === 'assistant') {
        seen(message.message.id).resolve?.();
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
        // `[message id, conversation, count]`: stop reading after that message until the mock API got
        // that many requests of the conversation.
        if (pauseAfter && message.type === 'assistant' && message.message.id === pauseAfter[0]) {
          await api.requested(pauseAfter[1], pauseAfter[2]);
        }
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
    userPostToolUse,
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
  'tool-failure': () => runRealCli('tool_failure', TOOL_FAILURE),
  'denied-dontask': () =>
    runRealCli('denied_dontask', WRITE_DENIED, { options: { permissionMode: 'dontAsk', allowedTools: ['Read'] } }),
  'denied-canusetool': () =>
    runRealCli('denied_canusetool', WRITE_DENIED, {
      options: { allowedTools: ['Read'], canUseTool: async () => ({ behavior: 'deny', message: 'Denied by test' }) },
    }),
  'denied-disallowed': () =>
    runRealCli(
      'denied_disallowed',
      denied('Bash', () => ({ command: 'echo hi', description: 'Say hi' })),
      {
        options: { disallowedTools: ['Bash'] },
      },
    ),
  'invalid-input': () => runRealCli('invalid_input', INVALID_INPUT),
  'foreground-subagent': () => runRealCli('foreground_subagent', FOREGROUND_SUBAGENT),
  'subagent-turn-limit': () =>
    runRealCli('turn_limit', SUBAGENT_TURN_LIMIT, {
      options: {
        agents: {
          // The mock API tells subagents apart by this start of the prompt on 0.2.x.
          reader: { description: 'Reads files.', prompt: 'You are an agent for Claude Code.', maxTurns: 1 },
        },
      },
    }),
  'resumed-subagent': () => runRealCli('resumed', RESUMED_SUBAGENT, { options: { allowedTools: ['SendMessage'] } }),
  'background-subagent': () => runRealCli('background_subagent', BACKGROUND_SUBAGENT),
  break: () => runRealCli('break', TEXT, { breakAfter: 'assistant' }),
  interrupt: () => runRealCli('interrupt', READ_THEN_HANG, { interruptOnRequest: ['main', 2] }),
  abort: () => runRealCli('abort', READ_THEN_HANG, { abortInPreToolUse: true }),
  'streaming-input': () => runRealCli('streaming_input', STREAMING_INPUT),
  // Both prompts are queued, and the app reads the first turn's result only after the second turn's tool ran.
  'slow-reader': () =>
    runRealCli('slow_reader', STREAMING_INPUT, {
      queued: true,
      pauseAfter: ['msg_slow_reader_1', 'main', 3],
    }),
  'set-model': () =>
    runRealCli('set_model', STREAMING_INPUT, {
      betweenTurns: q => q.setModel('claude-sonnet-5-5'),
    }),
  'idle-interrupt': () => runRealCli('idle_interrupt', FAILING_SECOND_TURN, { betweenTurns: q => q.interrupt() }),
  next: () => runRealCli('next', ONE_TOOL, { consume: 'next' }),
  'user-hooks': () => runRealCli('user_hooks', ONE_TOOL, { withUserHooks: true, tap: true }),
  'user-partial-messages': () =>
    runRealCli('user_partial', ONE_TOOL, { withUserHooks: true, options: { includePartialMessages: true } }),
  'user-partial-messages-subagent': () =>
    runRealCli('user_partial_subagent', FOREGROUND_SUBAGENT, { options: { includePartialMessages: true } }),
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
