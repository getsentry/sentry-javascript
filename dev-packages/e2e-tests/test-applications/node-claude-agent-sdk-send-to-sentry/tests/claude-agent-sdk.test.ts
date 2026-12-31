import { expect, test } from '@playwright/test';
import {
  GEN_AI_AGENT_NAME,
  GEN_AI_CONVERSATION_ID,
  GEN_AI_COST_TOTAL_TOKENS,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_TOOL_NAME,
  GEN_AI_USAGE_INPUT_TOKENS,
  GEN_AI_USAGE_OUTPUT_TOKENS,
} from '@sentry/conventions/attributes';
import { GEN_AI_CHAT, GEN_AI_EXECUTE_TOOL, GEN_AI_INVOKE_AGENT } from '@sentry/conventions/op';
import type { TraceItem } from '@sentry-internal/test-utils/cli';
import {
  EVENT_POLLING_OPTIONS,
  fetchSpanAttributes,
  fetchTrace,
  flattenTrace,
  traceTarget,
} from '@sentry-internal/test-utils/cli';

const MODEL = 'anthropic/claude-haiku-4.5';

interface AgentRun {
  traceId: string;
  sessionId: string;
  subtype: string;
  numTurns: number;
  costUsd: number;
  result: string;
}

async function runAgent(baseURL: string | undefined, route: string): Promise<AgentRun> {
  const run = (await (await fetch(`${baseURL}${route}`)).json()) as AgentRun;
  console.log(`${route}: ${JSON.stringify(run)}`);
  console.log(`Polling for the agent spans: sentry trace view ${traceTarget(run.traceId)}`);
  expect(run.subtype).toBe('success');
  return run;
}

/** Polls the trace until it has a span with each of `descriptions`, and returns its spans. */
async function waitForSpans(traceId: string, descriptions: string[]): Promise<TraceItem[]> {
  let spans: TraceItem[] = [];
  await expect
    .poll(
      () =>
        (spans = flattenTrace(fetchTrace(traceId)).filter(item => item.event_type === 'span')).map(s => s.description),
      EVENT_POLLING_OPTIONS,
    )
    .toEqual(expect.arrayContaining(descriptions));
  return spans;
}

async function waitForAttributes(traceId: string, span: TraceItem): Promise<Record<string, unknown>> {
  let attributes: Record<string, unknown> | undefined;
  await expect
    .poll(() => (attributes = fetchSpanAttributes(traceId, span.event_id!)), EVENT_POLLING_OPTIONS)
    .toBeDefined();
  return attributes!;
}

test('traces a run with one Read tool call', async ({ baseURL }) => {
  const run = await runAgent(baseURL, '/read-file');

  const spans = await waitForSpans(run.traceId, ['invoke_agent claude_code', 'execute_tool Read']);
  const root = spans.find(s => s.description === 'invoke_agent claude_code')!;
  const chats = spans.filter(s => s.op === GEN_AI_CHAT);
  const read = spans.find(s => s.description === 'execute_tool Read')!;

  expect(chats.length).toBeGreaterThanOrEqual(1);
  expect(chats.every(s => s.parent_span_id === root.event_id)).toBe(true);
  expect(read.parent_span_id).toBe(root.event_id);

  const rootAttributes = await waitForAttributes(run.traceId, root);
  expect(rootAttributes).toMatchObject({
    origin: 'auto.ai.claude_agent_sdk',
    'span.op': GEN_AI_INVOKE_AGENT,
    [GEN_AI_AGENT_NAME]: 'claude_code',
    [GEN_AI_CONVERSATION_ID]: run.sessionId,
  });
  expect(Number(rootAttributes[GEN_AI_USAGE_INPUT_TOKENS])).toBeGreaterThan(0);

  const chatAttributes = await waitForAttributes(run.traceId, chats[0]!);
  expect(chatAttributes).toMatchObject({
    origin: 'auto.ai.claude_agent_sdk',
    'span.op': GEN_AI_CHAT,
    [GEN_AI_REQUEST_MODEL]: MODEL,
    // Relay prices the call from its model and token counts.
    [GEN_AI_COST_TOTAL_TOKENS]: expect.any(Number),
  });
  expect(Number(chatAttributes[GEN_AI_USAGE_INPUT_TOKENS])).toBeGreaterThan(0);
  expect(Number(chatAttributes[GEN_AI_USAGE_OUTPUT_TOKENS])).toBeGreaterThan(0);

  const readAttributes = await waitForAttributes(run.traceId, read);
  expect(readAttributes).toMatchObject({
    origin: 'auto.ai.claude_agent_sdk',
    'span.op': GEN_AI_EXECUTE_TOOL,
    [GEN_AI_TOOL_NAME]: 'Read',
  });
});

test('traces a subagent started through the Agent tool', async ({ baseURL }) => {
  const run = await runAgent(baseURL, '/subagent');

  const spans = await waitForSpans(run.traceId, [
    'invoke_agent claude_code',
    'execute_tool Agent',
    'invoke_agent file-reader',
    'execute_tool Read',
  ]);
  const agentTool = spans.find(s => s.description === 'execute_tool Agent')!;
  // The subagent runs in the background, so a second turn can follow to read its report.
  const turn = spans.find(s => s.event_id === agentTool.parent_span_id);
  const subagent = spans.find(s => s.description === 'invoke_agent file-reader')!;
  const read = spans.find(s => s.description === 'execute_tool Read')!;

  expect(turn?.description).toBe('invoke_agent claude_code');
  expect(subagent.parent_span_id).toBe(agentTool.event_id);
  expect(read.parent_span_id).toBe(subagent.event_id);

  expect(await waitForAttributes(run.traceId, subagent)).toMatchObject({
    origin: 'auto.ai.claude_agent_sdk',
    'span.op': GEN_AI_INVOKE_AGENT,
    [GEN_AI_AGENT_NAME]: 'file-reader',
    [GEN_AI_CONVERSATION_ID]: run.sessionId,
  });
});
