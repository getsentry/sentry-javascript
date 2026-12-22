import type { SerializedStreamedSpan } from '@sentry/core';
import {
  ERROR_TYPE,
  GEN_AI_AGENT_NAME,
  GEN_AI_CONVERSATION_ID,
  GEN_AI_INPUT_MESSAGES,
  GEN_AI_OPERATION_NAME,
  GEN_AI_OUTPUT_MESSAGES,
  GEN_AI_PROVIDER_NAME,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_RESPONSE_FINISH_REASONS,
  GEN_AI_RESPONSE_MODEL,
  GEN_AI_SYSTEM_INSTRUCTIONS,
  GEN_AI_TOOL_CALL_ARGUMENTS,
  GEN_AI_TOOL_CALL_RESULT,
  GEN_AI_TOOL_NAME,
  GEN_AI_USAGE_INPUT_TOKENS,
  GEN_AI_USAGE_OUTPUT_TOKENS,
  GEN_AI_USAGE_TOTAL_TOKENS,
  SENTRY_OP,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { GEN_AI_CHAT, GEN_AI_EXECUTE_TOOL, GEN_AI_INVOKE_AGENT } from '@sentry/conventions/op';
import { afterAll, describe, expect } from 'vitest';
import type { createRunner } from '../../../utils/runner';
import { cleanupChildProcesses, createEsmTests } from '../../../utils/runner';

const ORIGIN = 'auto.ai.claude_agent_sdk';

// The package downloads a CLI of more than 200 MB, so only this suite installs it.
const OPTIONS = {
  additionalDependencies: { '@anthropic-ai/claude-agent-sdk': '0.3.356' },
};

// The requests to the mock API have traces of their own, which can arrive first.
async function collectSpans(runner: ReturnType<typeof createRunner>): Promise<SerializedStreamedSpan[]> {
  const spans = runner.collectStreamedSpansUntilSegment('main');
  await runner.start().completed();
  return spans;
}

function findSpan(spans: SerializedStreamedSpan[], name: string): SerializedStreamedSpan {
  const span = spans.find(span => span.name === name);
  expect(span, `span "${name}"`).toBeDefined();
  return span!;
}

/** The spans that the integration created directly under `parent`, which is a span or the name of one. */
function getChildren(
  spans: SerializedStreamedSpan[],
  parent: SerializedStreamedSpan | string,
): SerializedStreamedSpan[] {
  const { span_id: parentId } = typeof parent === 'string' ? findSpan(spans, parent) : parent;
  return spans.filter(span => span.parent_span_id === parentId && span.attributes[SENTRY_ORIGIN]?.value === ORIGIN);
}

function findToolSpan(spans: SerializedStreamedSpan[], toolCallId: string): SerializedStreamedSpan {
  const span = spans.find(span => span.attributes['gen_ai.tool.call.id']?.value === toolCallId);
  expect(span, `span of tool call "${toolCallId}"`).toBeDefined();
  return span!;
}

function getAttributeValues(span: SerializedStreamedSpan | undefined): Record<string, unknown> {
  return Object.fromEntries(Object.entries(span?.attributes ?? {}).map(([key, { value }]) => [key, value]));
}

// Each run starts Claude Code, which takes a while on a slow machine.
describe('Claude Agent SDK integration', { timeout: 60_000 }, () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  // The package is ESM-only, and Node before 24.13 cannot instrument a file that `require()` loads as ESM.
  createEsmTests(
    __dirname,
    'scenario.mjs',
    'instrument.mjs',
    (createRunner, test) => {
      test('creates a span for each agent run, without inputs and outputs when `dataCollection` turns them off', async () => {
        const spans = await collectSpans(createRunner());

        const main = findSpan(spans, 'main');
        expect(new Set(spans.map(span => span.trace_id))).toEqual(new Set([main.trace_id]));

        const successRuns = getChildren(spans, 'success');
        expect(successRuns).toHaveLength(1);
        expect(successRuns[0]!.name).toBe('invoke_agent');
        expect(successRuns[0]!.status).toBe('ok');
        expect(getAttributeValues(successRuns[0])).toMatchObject({
          [SENTRY_OP]: GEN_AI_INVOKE_AGENT,
          [GEN_AI_OPERATION_NAME]: 'invoke_agent',
          [GEN_AI_PROVIDER_NAME]: 'anthropic',
          [GEN_AI_REQUEST_MODEL]: 'claude-haiku-5-5',
          [GEN_AI_CONVERSATION_ID]: expect.any(String),
          [GEN_AI_USAGE_INPUT_TOKENS]: 10,
          [GEN_AI_USAGE_OUTPUT_TOKENS]: 7,
          [GEN_AI_USAGE_TOTAL_TOKENS]: 17,
        });
        expect(successRuns[0]!.attributes[GEN_AI_INPUT_MESSAGES]).toBeUndefined();
        expect(successRuns[0]!.attributes[GEN_AI_SYSTEM_INSTRUCTIONS]).toBeUndefined();
        expect(successRuns[0]!.attributes[GEN_AI_OUTPUT_MESSAGES]).toBeUndefined();
        // The app still gets its messages, and its own callbacks run inside the agent run.
        expect(findSpan(spans, 'success').attributes['app.result']?.value).toBe('Paris');
        expect(findSpan(spans, 'app hook').parent_span_id).toBe(successRuns[0]!.span_id);

        // Tracing turns on partial messages, but only an app that asks for them gets them.
        expect(findSpan(spans, 'success').attributes['app.messages']?.value).toBe(
          'session_title_changed init assistant success',
        );
        expect(findSpan(spans, 'partial messages').attributes['app.messages']?.value).toContain('stream_event');

        const failedRuns = getChildren(spans, 'error');
        expect(failedRuns).toHaveLength(1);
        expect(failedRuns[0]!.status).toBe('error');
        expect(failedRuns[0]!.attributes[ERROR_TYPE]?.value).toBe('api_error');

        const [appConversationRun] = getChildren(spans, 'app conversation');
        expect(appConversationRun!.attributes[GEN_AI_CONVERSATION_ID]?.value).toBe('set-by-app');

        const abortedRuns = getChildren(spans, 'aborted');
        expect(abortedRuns).toHaveLength(1);
        // Span streaming sends `cancelled` as `ok`.
        expect(abortedRuns[0]!.status).toBe('ok');
        expect(findSpan(spans, 'aborted').attributes['app.error']?.value).toContain('aborted');

        // Claude Code already reports this run to Sentry itself.
        expect(getChildren(spans, 'native telemetry')).toHaveLength(0);
        expect(findSpan(spans, 'native telemetry').attributes['app.result']?.value).toBe('Paris');
      });

      test('creates a span for each run of a query with several user messages', async () => {
        const spans = await collectSpans(createRunner());

        const runs = getChildren(spans, 'chat');
        expect(runs).toHaveLength(2);
        expect(runs.map(run => run.attributes[GEN_AI_USAGE_TOTAL_TOKENS]?.value)).toEqual([17, 17]);
        expect(runs[1]!.attributes[GEN_AI_CONVERSATION_ID]).toEqual(runs[0]!.attributes[GEN_AI_CONVERSATION_ID]);
        expect(runs[1]!.start_timestamp).toBeGreaterThanOrEqual(runs[0]!.end_timestamp);

        const hookParents = spans.filter(span => span.name === 'chat hook').map(span => span.parent_span_id);
        expect(hookParents).toEqual(runs.map(run => run.span_id));
      });

      test('creates a span for each model call', async () => {
        const spans = await collectSpans(createRunner());

        const [run] = getChildren(spans, 'success');
        const calls = getChildren(spans, run!);
        expect(calls).toHaveLength(1);
        expect(calls[0]!.name).toBe('chat claude-haiku-5-5');
        expect(calls[0]!.status).toBe('ok');
        expect(getAttributeValues(calls[0])).toMatchObject({
          [SENTRY_OP]: GEN_AI_CHAT,
          [GEN_AI_OPERATION_NAME]: 'chat',
          [GEN_AI_PROVIDER_NAME]: 'anthropic',
          [GEN_AI_REQUEST_MODEL]: 'claude-haiku-5-5',
          [GEN_AI_RESPONSE_MODEL]: 'claude-haiku-5-5',
          [GEN_AI_RESPONSE_FINISH_REASONS]: '["end_turn"]',
          [GEN_AI_CONVERSATION_ID]: run!.attributes[GEN_AI_CONVERSATION_ID]?.value,
          [GEN_AI_USAGE_INPUT_TOKENS]: 10,
          [GEN_AI_USAGE_OUTPUT_TOKENS]: 7,
        });
        expect(calls[0]!.attributes[GEN_AI_INPUT_MESSAGES]).toBeUndefined();
        expect(calls[0]!.attributes[GEN_AI_OUTPUT_MESSAGES]).toBeUndefined();

        const chatCalls = getChildren(spans, 'chat').map(chatRun => getChildren(spans, chatRun).length);
        expect(chatCalls).toEqual([1, 1]);

        const [failedRun] = getChildren(spans, 'error');
        const failedCalls = getChildren(spans, failedRun!);
        expect(failedCalls).toHaveLength(1);
        expect(failedCalls[0]!.status).toBe('error');
      });

      test('creates a span for each tool call', async () => {
        const spans = await collectSpans(createRunner());

        const [run] = getChildren(spans, 'tools');
        const children = getChildren(spans, run!);
        expect(children.filter(span => span.attributes[SENTRY_OP]?.value === GEN_AI_CHAT)).toHaveLength(2);

        const read = findToolSpan(children, 'read');
        expect(read.name).toBe('execute_tool Read');
        expect(read.status).toBe('ok');
        expect(getAttributeValues(read)).toMatchObject({
          [SENTRY_OP]: GEN_AI_EXECUTE_TOOL,
          [GEN_AI_OPERATION_NAME]: 'execute_tool',
          [GEN_AI_TOOL_NAME]: 'Read',
          [GEN_AI_CONVERSATION_ID]: run!.attributes[GEN_AI_CONVERSATION_ID]?.value,
        });
        expect(read.attributes[GEN_AI_TOOL_CALL_ARGUMENTS]).toBeUndefined();
        expect(read.attributes[GEN_AI_TOOL_CALL_RESULT]).toBeUndefined();

        const failedRead = findToolSpan(children, 'read-missing');
        expect(failedRead.status).toBe('error');
        expect(failedRead.attributes[ERROR_TYPE]?.value).toBe('tool_error');
      });

      test('creates a span for each subagent, under the tool call that started it', async () => {
        const spans = await collectSpans(createRunner());

        for (const [name, toolCallId] of [
          ['subagent', 'subagent'],
          ['background subagent', 'background-subagent'],
        ] as const) {
          const [run] = getChildren(spans, name);
          const toolCall = findToolSpan(spans, toolCallId);
          expect(toolCall.parent_span_id).toBe(run!.span_id);

          const subagents = getChildren(spans, toolCall);
          expect(subagents).toHaveLength(1);
          expect(subagents[0]!.name).toBe('invoke_agent reader');
          expect(subagents[0]!.status).toBe('ok');
          expect(getAttributeValues(subagents[0])).toMatchObject({
            [SENTRY_OP]: GEN_AI_INVOKE_AGENT,
            [GEN_AI_AGENT_NAME]: 'reader',
            [GEN_AI_REQUEST_MODEL]: 'claude-haiku-5-5',
            [GEN_AI_CONVERSATION_ID]: run!.attributes[GEN_AI_CONVERSATION_ID]?.value,
          });
          expect(getChildren(spans, subagents[0]!).map(span => span.name)).toEqual(['execute_tool Read']);
        }
      });
    },
    OPTIONS,
  );

  createEsmTests(
    __dirname,
    'scenario.mjs',
    'instrument-with-options.mjs',
    (createRunner, test) => {
      test('records inputs and outputs when the integration options ask for it', async () => {
        const spans = await collectSpans(createRunner());

        const [run] = getChildren(spans, 'success');
        expect(getAttributeValues(run)).toMatchObject({
          [GEN_AI_SYSTEM_INSTRUCTIONS]: '[{"type":"text","content":"You are a geography teacher."}]',
          [GEN_AI_INPUT_MESSAGES]: '[{"role":"user","content":"What is the capital of France?"}]',
          [GEN_AI_OUTPUT_MESSAGES]: '[{"role":"assistant","parts":[{"type":"text","content":"Paris"}]}]',
        });

        expect(getAttributeValues(findToolSpan(spans, 'read'))).toMatchObject({
          [GEN_AI_TOOL_CALL_ARGUMENTS]: '{"file_path":"capital.txt"}',
          [GEN_AI_TOOL_CALL_RESULT]: expect.stringContaining('Paris'),
        });

        for (const toolCallId of ['subagent', 'background-subagent']) {
          const [subagent] = getChildren(spans, findToolSpan(spans, toolCallId));
          expect(getAttributeValues(subagent)).toMatchObject({
            [GEN_AI_INPUT_MESSAGES]: '[{"role":"user","content":"Find the capital in capital.txt"}]',
            [GEN_AI_OUTPUT_MESSAGES]: '[{"role":"assistant","parts":[{"type":"text","content":"Paris"}]}]',
          });
        }

        // A model call has the whole conversation as its input.
        const [, secondRun] = getChildren(spans, 'chat');
        expect(getAttributeValues(getChildren(spans, secondRun!)[0])).toMatchObject({
          [GEN_AI_INPUT_MESSAGES]:
            '[{"role":"user","content":"First question"},{"role":"assistant","content":[{"type":"text","text":"Paris"}]},{"role":"user","content":"Second question"}]',
          [GEN_AI_OUTPUT_MESSAGES]:
            '[{"role":"assistant","parts":[{"type":"text","content":"Paris"}],"finish_reason":"end_turn"}]',
        });

        // `/clear` and `/compact` are runs without a model call.
        const [, , clearedRun] = getChildren(spans, 'cleared chat');
        expect(getChildren(spans, clearedRun!)[0]!.attributes[GEN_AI_INPUT_MESSAGES]?.value).toBe(
          '[{"role":"user","content":"/clear"},{"role":"user","content":"Second question"}]',
        );
        const [, , , compactedRun] = getChildren(spans, 'compacted chat');
        const compactedInput = getChildren(spans, compactedRun!)[0]!.attributes[GEN_AI_INPUT_MESSAGES]?.value;
        expect(JSON.parse(compactedInput as string)).toEqual([
          { role: 'user', content: expect.stringContaining('continued from a previous conversation') },
          // Claude Code keeps the last answer.
          { role: 'assistant', content: [{ type: 'text', text: 'Paris' }] },
          { role: 'user', content: expect.stringContaining('Compacted') },
          { role: 'user', content: 'Third question' },
        ]);

        expect(getChildren(spans, 'chat').map(run => run.attributes[GEN_AI_INPUT_MESSAGES]?.value)).toEqual([
          '[{"role":"user","content":"First question"}]',
          '[{"role":"user","content":"Second question"}]',
        ]);
      });
    },
    OPTIONS,
  );
});
