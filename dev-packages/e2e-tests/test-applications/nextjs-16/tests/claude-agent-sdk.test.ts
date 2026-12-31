import { expect, test } from '@playwright/test';
import {
  GEN_AI_PROVIDER_NAME,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_TOOL_NAME,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { GEN_AI_CHAT, GEN_AI_EXECUTE_TOOL, GEN_AI_INVOKE_AGENT } from '@sentry/conventions/op';
import { collectStreamedSpans, getRuntime, getSpanOp } from '@sentry-internal/test-utils';
import { isVinext } from './isVinext';

test.skip(isVinext, 'vinext does not run the webpack or Turbopack loader that injects the Claude Agent SDK channel');
// The SDK starts the fake CLI on Workers but never writes to its stdin, so the request hangs.
test.skip(getRuntime() === 'cloudflare', 'The Claude Agent SDK hangs on Workers');

test('Instruments the Claude Agent SDK automatically via orchestrion', async ({ baseURL }) => {
  const spansPromise = collectStreamedSpans('nextjs-16', spans =>
    [GEN_AI_INVOKE_AGENT, GEN_AI_CHAT, GEN_AI_EXECUTE_TOOL].every(op => spans.some(span => getSpanOp(span) === op)),
  );

  const response = await fetch(`${baseURL}/api/claude-agent-sdk`);
  expect(await response.json()).toEqual({ result: 'apple' });

  const spans = await spansPromise;

  const agentSpan = spans.find(span => getSpanOp(span) === GEN_AI_INVOKE_AGENT);
  expect(agentSpan?.attributes[SENTRY_ORIGIN]?.value).toBe('auto.ai.claude_agent_sdk');
  expect(agentSpan?.attributes[GEN_AI_PROVIDER_NAME]?.value).toBe('anthropic');
  expect(agentSpan?.attributes[GEN_AI_REQUEST_MODEL]?.value).toBe('claude-haiku-5-5');

  const chatSpans = spans.filter(span => getSpanOp(span) === GEN_AI_CHAT);
  expect(chatSpans.length).toBeGreaterThan(0);
  expect(chatSpans[0]?.name).toBe('chat claude-haiku-5-5');
  expect(chatSpans[0]?.attributes[SENTRY_ORIGIN]?.value).toBe('auto.ai.claude_agent_sdk');
  expect(chatSpans[0]?.attributes[GEN_AI_REQUEST_MODEL]?.value).toBe('claude-haiku-5-5');

  const toolSpan = spans.find(span => getSpanOp(span) === GEN_AI_EXECUTE_TOOL);
  expect(toolSpan?.name).toBe('execute_tool Read');
  expect(toolSpan?.attributes[SENTRY_ORIGIN]?.value).toBe('auto.ai.claude_agent_sdk');
  expect(toolSpan?.attributes[GEN_AI_TOOL_NAME]?.value).toBe('Read');
  expect(toolSpan?.parent_span_id).toBe(agentSpan?.span_id);
});
