import {
  GEN_AI_CONVERSATION_ID,
  GEN_AI_OUTPUT_MESSAGES,
  GEN_AI_SYSTEM_INSTRUCTIONS,
  GEN_AI_USAGE_INPUT_TOKENS,
  GEN_AI_USAGE_OUTPUT_TOKENS,
  SENTRY_OP,
} from '@sentry/conventions/attributes';
import { GEN_AI_INVOKE_AGENT } from '@sentry/conventions/op';
import type { Span } from '@sentry/core';
import { getIsolationScope, spanToStaticSpanJSON } from '@sentry/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RunEvent } from './helpers';
import { onlySpan, replay, setUpClient, spanTree, tearDownClient } from './helpers';

type Row = [name: string, parent: string | undefined, status: string | undefined, start: number, end: number];
type MessageEvent = RunEvent & { kind: 'message' };

const MODEL = 'claude-haiku-5-5';
const STOPPED = { subtype: 'error_during_execution', is_error: true };
const INIT: MessageEvent = {
  t: 0,
  kind: 'message',
  message: { type: 'system', subtype: 'init', model: MODEL, session_id: 'session-1' },
};
const READ = { name: 'Read', input: { file_path: '/workspace/a.txt' } };

function message(t: number, fields: Record<string, unknown>): MessageEvent {
  return { t, kind: 'message', message: { parent_tool_use_id: null, ...fields } };
}

function assistant(
  t: number,
  id: string,
  content: unknown = 'hi',
  parentToolUseId: string | null = null,
): MessageEvent {
  return message(t, {
    type: 'assistant',
    uuid: `uuid_${id}`,
    parent_tool_use_id: parentToolUseId,
    message: {
      id,
      model: MODEL,
      content: typeof content === 'string' ? [{ type: 'text', text: content }] : [content],
      usage: { input_tokens: 5 },
    },
  });
}

function toolUse(id: string, { name, input }: { name: string; input: unknown }): Record<string, unknown> {
  return { type: 'tool_use', id, name, input };
}

function toolResult(t: number, id: string): MessageEvent {
  return message(t, {
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'apple' }] },
  });
}

function result(t = 30, fields: Record<string, unknown> = {}): MessageEvent {
  return message(t, { type: 'result', subtype: 'success', is_error: false, ...fields });
}

const ONE_READ: RunEvent[] = [
  { ...INIT, t: 100 },
  assistant(1000, 'msg_1', toolUse('toolu_read', READ)),
  toolResult(1011, 'toolu_read'),
  assistant(2000, 'msg_2', 'apple'),
  result(2005),
];

describe('claude-agent-sdk run', () => {
  let spans: Span[];

  beforeEach(() => {
    ({ spans } = setUpClient());
  });

  afterEach(() => {
    tearDownClient();
  });

  function rows(): Row[] {
    return spanTree(spans).map(node => [node.name, node.parent, node.status, node.start, node.end]);
  }

  function rootSpan(): ReturnType<typeof spanToStaticSpanJSON> {
    return onlySpan(spans, span => span.data[SENTRY_OP] === GEN_AI_INVOKE_AGENT && !span.parent_span_id);
  }

  it('keeps a conversation id the app set over the session id', () => {
    getIsolationScope().setConversationId('support-ticket-4711');

    replay(ONE_READ);

    const ids = spans.map(span => spanToStaticSpanJSON(span).data[GEN_AI_CONVERSATION_ID]);
    expect(ids).toHaveLength(3);
    expect(new Set(ids)).toEqual(new Set(['support-ticket-4711']));
  });

  it('opens no chat for a message Claude Code made itself, and fails the open chat when it carries an error', () => {
    replay([
      INIT,
      assistant(10, 'msg_1'),
      message(20, { type: 'assistant', error: 'rate_limit', message: { id: 'msg_2', model: '<synthetic>' } }),
      result(),
    ]);

    expect(rows()).toEqual([
      ['chat claude-haiku-5-5', 'invoke_agent claude_code', 'internal_error', 0, 10],
      ['invoke_agent claude_code', undefined, 'ok', 0, 30],
    ]);
  });

  it.each<[string, RunEvent[]]>([
    ['an `aborted_streaming` result', [result(30, { ...STOPPED, terminal_reason: 'aborted_streaming' })]],
    ['a result after `interrupt()`', [{ t: 20, kind: 'interrupt' }, result(30, STOPPED)]],
  ])('ends a run stopped mid-stream as cancelled, from %s', (_, end) => {
    replay([INIT, assistant(10, 'msg_1'), ...end]);

    expect(rootSpan().status).toBe('cancelled');
  });

  it('ends a run `interrupt()` stopped as cancelled when the iterator throws before a result', () => {
    replay([
      INIT,
      assistant(10, 'msg_1'),
      { t: 20, kind: 'interrupt' },
      { t: 30, kind: 'error', error: 'Claude Code process exited with code 1' },
    ]);

    expect(rootSpan().status).toBe('cancelled');
  });

  it.each([
    ['clear', 1],
    [undefined, 1],
    ['plan_mode_exit', 2],
  ])('gives the turn after a reset with trigger %s its own span unless it is `/clear`', (trigger, turns) => {
    replay([
      INIT,
      result(10),
      message(20, { type: 'conversation_reset', trigger, new_conversation_id: 'session-2' }),
      { ...INIT, t: 21 },
      result(30),
    ]);

    expect(rows().filter(([name]) => name === 'invoke_agent claude_code')).toHaveLength(turns);
  });

  it('keeps a finished chat ok when the next model call fails', () => {
    replay([
      INIT,
      assistant(10, 'msg_1', toolUse('toolu_read', READ)),
      toolResult(13, 'toolu_read'),
      message(20, { type: 'assistant', error: 'rate_limit', message: { id: 'msg_2', model: '<synthetic>' } }),
      result(30, { is_error: true }),
    ]);

    expect(rows().find(([name]) => name.startsWith('chat'))?.[2]).toBe('ok');
  });

  it('records the system prompt of an app that passes it as an object', () => {
    replay([INIT, result()], {
      options: { recordInputs: true },
      queryOptions: { systemPrompt: { type: 'custom', prompt: ['You are a release bot.'] } },
    });

    expect(rootSpan().data[GEN_AI_SYSTEM_INSTRUCTIONS]).toBe(
      JSON.stringify([{ type: 'text', content: 'You are a release bot.' }]),
    );
  });

  it('does not record the error text of a failed turn as output', () => {
    replay([INIT, result(30, { is_error: true, result: 'API Error: 400 prompt is too long' })], {
      options: { recordOutputs: true },
    });

    const turn = onlySpan(spans, span => span.data[SENTRY_OP] === GEN_AI_INVOKE_AGENT);
    expect(turn.status).toBe('internal_error');
    expect(turn.data).not.toHaveProperty([GEN_AI_OUTPUT_MESSAGES]);
  });

  it('marks a chat whose assistant message carries an error', () => {
    const failed = assistant(10, 'msg_1');
    replay([INIT, { ...failed, message: { ...failed.message, error: 'rate_limit' } }, result()]);

    expect(rows()).toContainEqual(['chat claude-haiku-5-5', 'invoke_agent claude_code', 'internal_error', 0, 10]);
  });

  it('cancels the chat a refusal fallback supersedes', () => {
    const fallback = assistant(15, 'msg_2');
    replay([
      INIT,
      assistant(10, 'msg_1'),
      { ...fallback, message: { ...fallback.message, supersedes: ['uuid_msg_1'] } },
      result(),
    ]);

    const chats = spanTree(spans).filter(node => node.name.startsWith('chat'));
    expect(chats.map(node => node.status)).toEqual(['cancelled', 'ok']);
  });

  it('gives `/clear` no turn, and the next turn the new session id', () => {
    const init = { ...INIT.message, session_id: 'after-clear' };
    replay([
      INIT,
      assistant(10, 'msg_1'),
      result(30, { usage: { input_tokens: 10, output_tokens: 2 } }),
      message(40, { type: 'conversation_reset', new_conversation_id: 'after-clear', session_id: 'session-1' }),
      message(41, init),
      result(42, { result: '', usage: { input_tokens: 0, output_tokens: 0 } }),
      message(50, init),
      assistant(55, 'msg_2'),
      result(60, { usage: { input_tokens: 7, output_tokens: 1 } }),
    ]);

    const turns = spans
      .map(span => spanToStaticSpanJSON(span))
      .filter(span => span.data[SENTRY_OP] === GEN_AI_INVOKE_AGENT)
      .map(span => [
        span.data[GEN_AI_CONVERSATION_ID],
        span.data[GEN_AI_USAGE_INPUT_TOKENS],
        span.data[GEN_AI_USAGE_OUTPUT_TOKENS],
      ]);
    expect(turns).toEqual([
      ['session-1', 10, 2],
      ['after-clear', 7, 1],
    ]);
  });
});
