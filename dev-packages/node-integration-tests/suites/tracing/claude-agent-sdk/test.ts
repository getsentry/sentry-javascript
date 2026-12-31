import type { SerializedStreamedSpan } from '@sentry/core';
import {
  GEN_AI_AGENT_NAME,
  GEN_AI_CONVERSATION_ID,
  GEN_AI_COST_TOTAL_TOKENS,
  GEN_AI_INPUT_MESSAGES,
  GEN_AI_OPERATION_NAME,
  GEN_AI_OUTPUT_MESSAGES,
  GEN_AI_PROVIDER_NAME,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_RESPONSE_FINISH_REASONS,
  GEN_AI_RESPONSE_ID,
  GEN_AI_SYSTEM_INSTRUCTIONS,
  GEN_AI_USAGE_CACHE_CREATION_INPUT_TOKENS,
  GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS,
  GEN_AI_USAGE_INPUT_TOKENS,
  GEN_AI_USAGE_OUTPUT_TOKENS,
  GEN_AI_USAGE_TOTAL_TOKENS,
  SENTRY_OP,
  SENTRY_ORIGIN,
  SENTRY_STATUS_MESSAGE,
} from '@sentry/conventions/attributes';
import { GEN_AI_CHAT, GEN_AI_INVOKE_AGENT } from '@sentry/conventions/op';
import { join } from 'path';
import { afterAll, describe, expect } from 'vitest';
import type { createRunner as createRunnerType } from '../../../utils/runner';
import { cleanupChildProcesses, createEsmTests } from '../../../utils/runner';

type Runner = ReturnType<typeof createRunnerType>;
type Span = SerializedStreamedSpan;

const ORIGIN = 'auto.ai.claude_agent_sdk';
const SESSION_ID = '00000000-0000-4000-8000-000000000001';
const FORK_SESSION_ID = '00000000-0000-4000-8000-000000000002';
const MODEL = 'claude-haiku-5-5';
const CONTINUED_TRACE_ID = '12312012123120121231201212312012';
const CONTINUED_PARENT_SPAN_ID = '1121201211212012';
const OPS: Record<string, string> = {
  invoke_agent: GEN_AI_INVOKE_AGENT,
  chat: GEN_AI_CHAT,
};

const attr = (span: Span | undefined, key: string): unknown => span?.attributes[key]?.value;

function statusOf(span: Span): string {
  return span.status === 'error' ? `error:${attr(span, SENTRY_STATUS_MESSAGE)}` : span.status;
}

function childrenOf(spans: Span[], parent: Span): Span[] {
  return spans
    .filter(span => span.parent_span_id === parent.span_id)
    .sort((a, b) => a.start_timestamp - b.start_timestamp || a.end_timestamp - b.end_timestamp);
}

/** `name id (status)` per span, indented by depth, in start order. */
function tree(spans: Span[], parent: Span, depth = 0): string[] {
  return childrenOf(spans, parent).flatMap(span => {
    const id = attr(span, GEN_AI_RESPONSE_ID);
    return [
      `${'  '.repeat(depth)}${span.name}${id ? ` ${id}` : ''} (${statusOf(span)})`,
      ...tree(spans, span, depth + 1),
    ];
  });
}

/** Output tokens per chat, keyed by response id. */
function chatOutputTokens(spans: Span[]): Record<string, unknown> {
  return Object.fromEntries(
    spans
      .filter(span => attr(span, SENTRY_OP) === GEN_AI_CHAT)
      .map(span => [String(attr(span, GEN_AI_RESPONSE_ID)), attr(span, GEN_AI_USAGE_OUTPUT_TOKENS)]),
  );
}

/** The text of a span's one output message. */
function outputText(span: Span | undefined): unknown {
  const value = attr(span, GEN_AI_OUTPUT_MESSAGES);
  return value === undefined ? undefined : JSON.parse(String(value))[0].parts[0].content;
}

/** Token totals of each `invoke_agent` span of the main agent: input, output, total. */
function turnTokens(roots: Span[]): unknown[] {
  return roots.map(root =>
    [GEN_AI_USAGE_INPUT_TOKENS, GEN_AI_USAGE_OUTPUT_TOKENS, GEN_AI_USAGE_TOTAL_TOKENS].map(key => attr(root, key)),
  );
}

/**
 * What every span of the integration carries, and that each one sits inside its parent.
 * `conversationId: null` for a run that never got a session id.
 */
function expectGenAiSpans(spans: Span[], conversationId: string | null = SESSION_ID): void {
  const genAiSpans = spans.filter(span => attr(span, SENTRY_ORIGIN) === ORIGIN);
  expect(genAiSpans.length).toBeGreaterThan(0);
  for (const span of genAiSpans) {
    const operation = span.name.split(' ')[0]!;
    expect(attr(span, SENTRY_OP)).toBe(OPS[operation]);
    expect(attr(span, GEN_AI_OPERATION_NAME)).toBe(operation);
    expect(attr(span, GEN_AI_PROVIDER_NAME)).toBe('anthropic');
    expect(attr(span, GEN_AI_CONVERSATION_ID)).toBe(conversationId ?? undefined);
    expect(span.end_timestamp).toBeGreaterThanOrEqual(span.start_timestamp);

    const parent = spans.find(candidate => candidate.span_id === span.parent_span_id);
    if (parent && attr(parent, SENTRY_ORIGIN) === ORIGIN) {
      expect(span.start_timestamp).toBeGreaterThanOrEqual(parent.start_timestamp);
      expect(span.end_timestamp).toBeLessThanOrEqual(parent.end_timestamp);
    }
  }
}

interface ScenarioTrace {
  spans: Span[];
  /** The `invoke_agent` span of each turn, in start order. */
  roots: Span[];
  root: Span;
  tree: string[];
  outcome: {
    prompt: string;
    types: string[];
    /** How many `stream_event` messages the app read. */
    streamEvents: number;
    error?: string;
    sessionId: string;
    cwd: string;
    /** `<conversation> <message id>` per request the mock API got. */
    requests: string[];
    userHookCalls: string[];
    /** Whether the CLI got `--include-partial-messages`, and what the SDK answered its hooks. Tapped runs only. */
    partialFlag: boolean;
    hookResponses: unknown[];
    captured: Array<{ value: string; mechanism: unknown }>;
  };
}

/** Runs the named scenarios in one process, each under a `scenario <name>` span in its own trace. */
async function runScenarios(
  runner: Runner,
  sdkDir: string,
  names: string[],
  env: Record<string, string> = {},
): Promise<Record<string, ScenarioTrace>> {
  // These run without a scenario span; the test collects their traces itself.
  const scenarioNames = names.filter(name => name !== 'top-level' && name !== 'continue-trace');
  const collected = scenarioNames.map(name => runner.collectStreamedSpansUntilSegment(`scenario ${name}`));
  await runner
    .withEnv({
      CLAUDE_AGENT_SDK_SCENARIOS: names.join(','),
      CLAUDE_AGENT_SDK_DIR: sdkDir,
      ...env,
    })
    .start()
    .completed();

  const traces: Record<string, ScenarioTrace> = {};
  for (const [index, name] of scenarioNames.entries()) {
    const spans = await collected[index]!;
    const segment = spans.find(span => span.is_segment)!;
    const roots = childrenOf(spans, segment).filter(span => attr(span, SENTRY_OP) === GEN_AI_INVOKE_AGENT);
    const outcome = JSON.parse(String(attr(segment, 'test.outcome')));
    // The mock API answers anything it has no script for with an error, and logs it here.
    expect((outcome.requests ?? []).filter((request: string) => request.startsWith('unexpected'))).toEqual([]);
    traces[name] = {
      spans,
      roots,
      root: roots[0]!,
      tree: tree(spans, segment),
      outcome,
    };
  }
  return traces;
}

describe.each([['0.3.358'], ['0.2.113']])('Claude Agent SDK integration (%s)', version => {
  // The 0.2.x CLI differs from the current one in what it reports, as noted where a test depends on it.
  const legacy = version.startsWith('0.2.');

  afterAll(() => {
    cleanupChildProcesses();
  });

  // The SDK is ESM-only. One install per version: it pulls in the ~300 MB native CLI every scenario runs,
  // against a mock Anthropic API.
  createEsmTests(
    __dirname,
    'scenario.mjs',
    'instrument.mjs',
    (createRunner, test, sdkDir) => {
      test('creates an invoke_agent span with the chat and execute_tool spans of its turn', async () => {
        const traces = await runScenarios(createRunner(), sdkDir, ['text', 'one-tool', 'parallel-tools']);

        for (const trace of Object.values(traces)) {
          expect(trace.outcome.error).toBeUndefined();
          expect(trace.roots).toHaveLength(1);
          expectGenAiSpans(trace.spans);
        }

        const { text, 'one-tool': oneTool, 'parallel-tools': parallel } = traces;
        // One request per model call, and no side requests.
        expect(text!.outcome.requests).toEqual(['main msg_text_1']);
        expect(oneTool!.outcome.requests).toEqual(['main msg_one_tool_1', 'main msg_one_tool_2']);
        expect(text!.tree).toEqual(['invoke_agent claude_code (ok)', '  chat claude-haiku-5-5 msg_text_1 (ok)']);
        expect(oneTool!.tree).toEqual([
          'invoke_agent claude_code (ok)',
          '  chat claude-haiku-5-5 msg_one_tool_1 (ok)',
          '  chat claude-haiku-5-5 msg_one_tool_2 (ok)',
        ]);
        expect(parallel!.tree).toEqual([
          'invoke_agent claude_code (ok)',
          '  chat claude-haiku-5-5 msg_parallel_tools_1 (ok)',
          '  chat claude-haiku-5-5 msg_parallel_tools_2 (ok)',
        ]);

        // Output tokens come from the `message_delta` stream events the integration turned on.
        expect(chatOutputTokens(oneTool!.spans)).toEqual({ msg_one_tool_1: 30, msg_one_tool_2: 5 });
        expect(chatOutputTokens(parallel!.spans)).toEqual({ msg_parallel_tools_1: 60, msg_parallel_tools_2: 8 });

        const root = oneTool!.root;
        expect(attr(root, GEN_AI_AGENT_NAME)).toBe('claude_code');
        expect(attr(root, GEN_AI_REQUEST_MODEL)).toBe(MODEL);
        expect(attr(root, GEN_AI_RESPONSE_FINISH_REASONS)).toBe('["end_turn"]');
        // Totals from the result's `usage`. Input tokens include the cached ones.
        expect(attr(root, GEN_AI_USAGE_INPUT_TOKENS)).toBe(2680);
        expect(attr(root, GEN_AI_USAGE_CACHE_CREATION_INPUT_TOKENS)).toBe(200);
        expect(attr(root, GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS)).toBe(2200);
        expect(attr(root, GEN_AI_USAGE_OUTPUT_TOKENS)).toBe(35);
        expect(attr(root, GEN_AI_USAGE_TOTAL_TOKENS)).toBe(2715);
        // Relay prices each chat span; Claude Code's estimate would only guess for unknown models.
        expect(attr(root, GEN_AI_COST_TOTAL_TOKENS)).toBeUndefined();
        expect(JSON.parse(String(attr(root, GEN_AI_INPUT_MESSAGES)))).toEqual([
          { role: 'user', parts: [{ type: 'text', content: oneTool!.outcome.prompt }] },
        ]);
        expect(JSON.parse(String(attr(root, GEN_AI_OUTPUT_MESSAGES)))).toEqual([
          { role: 'assistant', parts: [{ type: 'text', content: 'apple' }] },
        ]);

        const [toolCall, answer] = childrenOf(oneTool!.spans, root);
        expect(attr(toolCall, GEN_AI_REQUEST_MODEL)).toBe(MODEL);
        expect(attr(toolCall, GEN_AI_USAGE_INPUT_TOKENS)).toBe(1320);
        expect(attr(toolCall, GEN_AI_USAGE_CACHE_CREATION_INPUT_TOKENS)).toBe(200);
        expect(attr(toolCall, GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS)).toBe(1000);
        expect(attr(toolCall, GEN_AI_USAGE_TOTAL_TOKENS)).toBe(1350);
        expect(attr(toolCall, GEN_AI_RESPONSE_FINISH_REASONS)).toBe('["tool_use"]');
        expect(JSON.parse(String(attr(toolCall, GEN_AI_OUTPUT_MESSAGES)))).toEqual([
          {
            role: 'assistant',
            parts: [
              {
                type: 'tool_call',
                id: 'toolu_one_tool',
                name: 'Read',
                arguments: JSON.stringify({ file_path: join(oneTool!.outcome.cwd, 'a.txt') }),
              },
            ],
          },
        ]);
        expect(answer!.start_timestamp).toBeGreaterThanOrEqual(toolCall!.end_timestamp);
        expect(attr(answer, GEN_AI_USAGE_INPUT_TOKENS)).toBe(1360);
        expect(attr(answer, GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS)).toBe(1200);
        expect(attr(answer, GEN_AI_USAGE_TOTAL_TOKENS)).toBe(1365);
        expect(attr(answer, GEN_AI_RESPONSE_FINISH_REASONS)).toBe('["end_turn"]');
      });

      test('creates one invoke_agent span per turn of a streamed prompt', async () => {
        const { 'streaming-input': streaming } = await runScenarios(createRunner(), sdkDir, ['streaming-input']);

        expect(streaming!.outcome.error).toBeUndefined();
        expectGenAiSpans(streaming!.spans);
        expect(streaming!.tree).toEqual([
          'invoke_agent claude_code (ok)',
          '  chat claude-haiku-5-5 msg_streaming_input_1 (ok)',
          'invoke_agent claude_code (ok)',
          '  chat claude-haiku-5-5 msg_streaming_input_2 (ok)',
          '  chat claude-haiku-5-5 msg_streaming_input_3 (ok)',
        ]);
        const [first, second] = streaming!.roots;
        expect(first!.end_timestamp).toBeLessThanOrEqual(second!.start_timestamp);
        expect(second!.trace_id).toBe(first!.trace_id);
        expect(streaming!.roots.map(outputText)).toEqual(['one', 'apple']);
        expect(turnTokens(streaming!.roots)).toEqual([
          [100, 3, 103],
          [300, 35, 335],
        ]);
        // A streamed prompt is not read, since that would consume it.
        expect(streaming!.roots.map(root => attr(root, GEN_AI_INPUT_MESSAGES))).toEqual([undefined, undefined]);
      });

      test('starts each turn with the state the app left the query in', async () => {
        const traces = await runScenarios(createRunner(), sdkDir, ['set-model', 'idle-interrupt']);

        const setModel = traces['set-model']!;
        expect(setModel.outcome.error).toBeUndefined();
        expect(setModel.roots.map(root => attr(root, GEN_AI_REQUEST_MODEL))).toEqual([MODEL, 'claude-sonnet-5-5']);

        // An `interrupt()` between turns stops nothing, so the failure of the next turn is its own.
        const interrupted = traces['idle-interrupt']!;
        expect(interrupted.roots.map(statusOf)).toEqual(['ok', 'error:internal_error']);
      });

      // `@anthropic-ai/claude-agent-sdk/core` exists from 0.3.282.
      test.runIf(!legacy)('traces queries made with the /core entry point', async () => {
        const { core } = await runScenarios(createRunner(), sdkDir, ['core']);

        expectGenAiSpans(core!.spans);
        expect(core!.tree).toEqual([
          'invoke_agent claude_code (ok)',
          '  chat claude-haiku-5-5 msg_core_1 (ok)',
          '  chat claude-haiku-5-5 msg_core_2 (ok)',
        ]);
        expect(chatOutputTokens(core!.spans)).toEqual({ msg_core_1: 30, msg_core_2: 5 });
      });

      test('ends every span when the app stops reading or the query fails', async () => {
        const traces = await runScenarios(createRunner(), sdkDir, ['break', 'interrupt', 'abort', 'sync-throw']);

        expect(traces.break!.outcome.types).toEqual(['system/init', 'assistant']);
        expect(traces.break!.tree).toEqual([
          'invoke_agent claude_code (ok)',
          '  chat claude-haiku-5-5 msg_break_1 (ok)',
        ]);
        expectGenAiSpans(traces.break!.spans);

        // Interrupted while the second model call hangs. Interrupted work ends as `cancelled`, which span
        // streaming sends as `ok`. Nothing is captured.
        const interrupt = traces.interrupt!;
        expect(interrupt.outcome.requests).toEqual(['main msg_interrupt_1', 'main msg_interrupt_2']);
        expect(interrupt.outcome.error).toMatch(/^Claude Code returned an error result/);
        expect(interrupt.tree).toEqual([
          'invoke_agent claude_code (ok)',
          '  chat claude-haiku-5-5 msg_interrupt_1 (ok)',
        ]);
        expect(interrupt.outcome.captured).toEqual([]);
        expectGenAiSpans(interrupt.spans);

        // Aborted while the tool's PreToolUse hook runs: the SDK kills the CLI before the tool runs.
        const abort = traces.abort!;
        expect(abort.outcome.error).toBe('Claude Code process aborted by user');
        expect(abort.tree).toEqual(['invoke_agent claude_code (ok)', '  chat claude-haiku-5-5 msg_abort_1 (ok)']);
        expect(abort.outcome.captured).toEqual([]);
        expectGenAiSpans(abort.spans);

        const syncThrow = traces['sync-throw']!;
        expect(syncThrow.outcome.error).toBe('sessionStore cannot be used with persistSession: false -- th');
        expect(syncThrow.tree).toEqual(['invoke_agent claude_code (error:internal_error)']);
        expectGenAiSpans(syncThrow.spans, null);
      });

      test('hides the partial messages it turned on, and leaves the ones the app asked for', async () => {
        const traces = await runScenarios(createRunner(), sdkDir, [
          'user-hooks',
          'next',
          'user-partial-messages',
          'user-no-partial-messages',
        ]);
        for (const trace of Object.values(traces)) {
          expect(trace.outcome.error).toBeUndefined();
          expectGenAiSpans(trace.spans);
        }

        // Partial messages bring a `requesting` status before each model call.
        const requesting = (trace: ScenarioTrace): number =>
          trace.outcome.types.filter(type => type === 'system/status:requesting').length;

        const userHooks = traces['user-hooks']!;
        expect(userHooks.outcome.partialFlag).toBe(true);
        expect(userHooks.outcome.streamEvents).toBe(0);
        expect(requesting(userHooks)).toBe(0);
        expect(userHooks.outcome.userHookCalls).toEqual([
          'PreToolUse toolu_user_hooks',
          'PostToolUse toolu_user_hooks',
        ]);
        expect(chatOutputTokens(userHooks.spans)).toEqual({ msg_user_hooks_1: 30, msg_user_hooks_2: 5 });
        // Reading with `next()` instead of `for await` hides them too.
        const next = traces.next!;
        expect(next.outcome.streamEvents).toBe(0);
        expect(requesting(next)).toBe(0);
        expect(next.outcome.types.at(-1)).toBe('result');
        expect(chatOutputTokens(next.spans)).toEqual({ msg_next_1: 30, msg_next_2: 5 });

        // Each scripted response streams six events: `message_start`, three for its one content block,
        // `message_delta` and `message_stop`.
        const userPartial = traces['user-partial-messages']!;
        expect(userPartial.outcome.streamEvents).toBe(12);
        expect(requesting(userPartial)).toBe(2);
        expect(userPartial.outcome.userHookCalls).toEqual([
          'PreToolUse toolu_user_partial',
          'PostToolUse toolu_user_partial',
        ]);
        expect(chatOutputTokens(userPartial.spans)).toEqual({ msg_user_partial_1: 30, msg_user_partial_2: 5 });

        // `includePartialMessages: false` from the app wins, so chats have no output tokens and no total.
        const userOff = traces['user-no-partial-messages']!;
        expect(userOff.outcome.partialFlag).toBe(false);
        expect(requesting(userOff)).toBe(0);
        expect(chatOutputTokens(userOff.spans)).toEqual({
          msg_user_no_partial_1: undefined,
          msg_user_no_partial_2: undefined,
        });
        for (const chat of userOff.spans.filter(span => attr(span, SENTRY_OP) === GEN_AI_CHAT)) {
          expect(attr(chat, GEN_AI_USAGE_TOTAL_TOKENS)).toBeUndefined();
          expect(attr(chat, GEN_AI_USAGE_INPUT_TOKENS)).toBeGreaterThan(0);
        }
      });

      test('counts only the calls of this run on a resumed, continued or forked session', async () => {
        const traces = await runScenarios(createRunner(), sdkDir, ['resume', 'continue', 'fork']);

        // The current CLI's `modelUsage` also counts the session's earlier calls; `usage` does not.
        for (const [name, conversationId] of [
          ['resume', SESSION_ID],
          ['continue', SESSION_ID],
          ['fork', FORK_SESSION_ID],
        ] as const) {
          const { root, spans, outcome } = traces[name]!;
          expect(outcome.error).toBeUndefined();
          expect(outcome.sessionId).toBe(conversationId);
          expectGenAiSpans(spans, conversationId);
          expect(turnTokens([root])).toEqual([[1100, 4, 1104]]);
          expect(chatOutputTokens(spans)).toEqual({ [`msg_${name}_1`]: 4 });
        }
      });

      test('keeps concurrent queries apart and stays in the trace it runs in', async () => {
        const runner = createRunner();
        const isTopLevelRoot = (span: Span): boolean =>
          span.is_segment && !span.parent_span_id && attr(span, SENTRY_OP) === GEN_AI_INVOKE_AGENT;
        const topLevel = runner.collectStreamedSpans(
          spans =>
            spans.some(isTopLevelRoot) && spans.some(span => attr(span, GEN_AI_RESPONSE_ID) === 'msg_top_level_text_1'),
        );
        const topLevelWithTool = runner.collectStreamedSpans(
          spans =>
            spans.some(isTopLevelRoot) &&
            spans.some(span => attr(span, GEN_AI_RESPONSE_ID) === 'msg_top_level_one_tool_2'),
        );
        const topLevelStreaming = runner.collectStreamedSpans(
          spans =>
            spans.filter(isTopLevelRoot).length === 2 &&
            spans.some(span => attr(span, GEN_AI_RESPONSE_ID) === 'msg_top_level_streaming_3'),
        );
        const continued = runner.collectStreamedSpans(spans =>
          spans.some(span => span.is_segment && span.trace_id === CONTINUED_TRACE_ID),
        );
        const traces = await runScenarios(runner, sdkDir, ['concurrent', 'top-level', 'continue-trace']);

        // Each query's calls go under its own invoke_agent span.
        const concurrent = traces.concurrent!;
        expectGenAiSpans(concurrent.spans);
        expect(concurrent.roots).toHaveLength(2);
        const responseIdsByRoot = concurrent.roots.map(root =>
          childrenOf(concurrent.spans, root).map(span => attr(span, GEN_AI_RESPONSE_ID)),
        );
        expect(responseIdsByRoot.sort()).toEqual([
          ['msg_concurrent_one_tool_1', 'msg_concurrent_one_tool_2'],
          ['msg_concurrent_parallel_1', 'msg_concurrent_parallel_2'],
        ]);

        // With no active span, each query starts its own trace.
        const [text, oneTool] = [await topLevel, await topLevelWithTool];
        const textRoot = text.find(span => span.is_segment)!;
        const oneToolRoot = oneTool.find(span => span.is_segment)!;
        expect(textRoot.name).toBe('invoke_agent claude_code');
        expect(oneToolRoot.name).toBe('invoke_agent claude_code');
        expect(textRoot.trace_id).not.toBe(oneToolRoot.trace_id);
        expectGenAiSpans(oneTool);
        // The turns of one query share its trace.
        const streaming = await topLevelStreaming;
        expect(streaming.filter(isTopLevelRoot)).toHaveLength(2);
        expect(new Set(streaming.map(span => span.trace_id)).size).toBe(1);
        expectGenAiSpans(streaming);

        // In `continueTrace`, the query joins the incoming trace.
        const continuedSpans = await continued;
        const continuedRoot = continuedSpans.find(span => span.is_segment)!;
        expect(continuedRoot.name).toBe('invoke_agent claude_code');
        expect(continuedRoot.parent_span_id).toBe(CONTINUED_PARENT_SPAN_ID);
        expect(tree(continuedSpans, continuedRoot)).toEqual([
          'chat claude-haiku-5-5 msg_continued_1 (ok)',
          'chat claude-haiku-5-5 msg_continued_2 (ok)',
        ]);
      });

      test('makes the current turn the parent of spans started in app hooks', async () => {
        const { 'app-spans': appSpans } = await runScenarios(createRunner(), sdkDir, ['app-spans']);
        const { spans } = appSpans!;
        expectGenAiSpans(spans);

        const parentId = (name: string): string | undefined => spans.find(span => span.name === name)?.parent_span_id;
        const turnOf = (responseId: string): string | undefined =>
          spans.find(span => attr(span, GEN_AI_RESPONSE_ID) === responseId)?.parent_span_id;
        // Each concurrent query nests its own hook spans.
        expect(parentId('app hook app_spans_one_tool')).toBe(turnOf('msg_app_spans_one_tool_1'));
        // The streamed prompt calls its tool in its second turn.
        expect(parentId('app hook app_spans_streaming')).toBe(turnOf('msg_app_spans_streaming_2'));
        expect(turnOf('msg_app_spans_streaming_2')).not.toBe(turnOf('msg_app_spans_streaming_1'));
        // The app's own reads keep their context.
        const segment = spans.find(span => span.is_segment)!;
        const reads = spans.filter(span => span.name.startsWith('app read'));
        expect(reads.map(span => span.parent_span_id)).toEqual(Array(5).fill(segment.span_id));
      });

      test('records no prompts or outputs when gen AI data collection is off', async () => {
        const { 'one-tool': oneTool } = await runScenarios(createRunner(), sdkDir, ['one-tool'], {
          CLAUDE_AGENT_SDK_TEST_MODE: 'no-recording',
        });

        expectGenAiSpans(oneTool!.spans);
        const genAiSpans = oneTool!.spans.filter(span => attr(span, SENTRY_ORIGIN) === ORIGIN);
        expect(genAiSpans).toHaveLength(3);
        for (const span of genAiSpans) {
          for (const key of [GEN_AI_INPUT_MESSAGES, GEN_AI_OUTPUT_MESSAGES, GEN_AI_SYSTEM_INSTRUCTIONS]) {
            expect(attr(span, key)).toBeUndefined();
          }
        }
        // Usage is not content, so it stays.
        expect(chatOutputTokens(oneTool!.spans)).toEqual({ msg_one_tool_1: 30, msg_one_tool_2: 5 });
      });

      test('runs span hooks and per-call recording functions on every span', async () => {
        const { 'one-tool': oneTool } = await runScenarios(createRunner(), sdkDir, ['one-tool'], {
          CLAUDE_AGENT_SDK_TEST_MODE: 'hooks',
        });

        const summary = oneTool!.spans
          .filter(span => attr(span, SENTRY_ORIGIN) === ORIGIN)
          .sort((a, b) => a.start_timestamp - b.start_timestamp)
          .map(span => ({
            name: span.name,
            start: attr(span, 'test.hook.start'),
            end: attr(span, 'test.hook.end'),
            recorded: [GEN_AI_INPUT_MESSAGES, GEN_AI_OUTPUT_MESSAGES].filter(key => attr(span, key) !== undefined),
          }));
        const chat = { name: 'chat claude-haiku-5-5', start: 'chat', end: 'chat', recorded: [GEN_AI_OUTPUT_MESSAGES] };
        expect(summary).toEqual([
          { name: 'invoke_agent claude_code', start: 'invoke_agent', end: 'invoke_agent', recorded: [] },
          chat,
          chat,
        ]);
      });

      test('leaves partial messages off with `enablePartialMessages: false`', async () => {
        const traces = await runScenarios(createRunner(), sdkDir, ['tapped-one-tool'], {
          CLAUDE_AGENT_SDK_TEST_MODE: 'no-partial',
        });

        const oneTool = traces['tapped-one-tool']!;
        expectGenAiSpans(oneTool.spans);
        expect(oneTool.outcome.partialFlag).toBe(false);
        expect(oneTool.tree).toEqual([
          'invoke_agent claude_code (ok)',
          '  chat claude-haiku-5-5 msg_one_tool_1 (ok)',
          '  chat claude-haiku-5-5 msg_one_tool_2 (ok)',
        ]);
        expect(chatOutputTokens(oneTool.spans)).toEqual({ msg_one_tool_1: undefined, msg_one_tool_2: undefined });
      });
    },
    { additionalDependencies: { '@anthropic-ai/claude-agent-sdk': version } },
  );
});
