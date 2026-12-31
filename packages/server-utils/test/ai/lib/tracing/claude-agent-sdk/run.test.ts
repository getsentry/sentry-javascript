import {
  GEN_AI_CONVERSATION_ID,
  GEN_AI_OUTPUT_MESSAGES,
  GEN_AI_SYSTEM_INSTRUCTIONS,
  GEN_AI_TOOL_CALL_ARGUMENTS,
  GEN_AI_TOOL_CALL_RESULT,
  GEN_AI_USAGE_INPUT_TOKENS,
  GEN_AI_USAGE_OUTPUT_TOKENS,
  SENTRY_OP,
} from '@sentry/conventions/attributes';
import { GEN_AI_CHAT, GEN_AI_INVOKE_AGENT } from '@sentry/conventions/op';
import type { Event, Span } from '@sentry/core';
import { getIsolationScope, spanToStaticSpanJSON } from '@sentry/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_TRACKED_CLAUDE_AGENT_SDK_ENTRIES } from '../../../../../src/ai/claude-agent-sdk/constants';
import { BLOB_SUBSTITUTE } from '../../../../../src/ai/core/utils';
import type { TestClient } from '../../../../mocks/client';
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
const BASH = { name: 'Bash', input: { command: 'make' } };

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

function toolResult(
  t: number,
  id: string,
  fields: Record<string, unknown> = {},
  parent: string | null = null,
): MessageEvent {
  return message(t, {
    type: 'user',
    parent_tool_use_id: parent,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'apple', ...fields }] },
  });
}

function hook(
  t: number,
  event: string,
  id: string,
  { name, input }: { name: string; input: unknown },
  fields: Record<string, unknown> = {},
): RunEvent {
  return {
    t,
    kind: 'hook',
    input: { hook_event_name: event, tool_use_id: id, tool_name: name, tool_input: input, ...fields },
  };
}

function result(t = 30, fields: Record<string, unknown> = {}): MessageEvent {
  return message(t, { type: 'result', subtype: 'success', is_error: false, ...fields });
}

const ONE_READ: RunEvent[] = [
  { ...INIT, t: 100 },
  assistant(1000, 'msg_1', toolUse('toolu_read', READ)),
  hook(1005, 'PreToolUse', 'toolu_read', READ),
  hook(1010, 'PostToolUse', 'toolu_read', READ, { tool_response: 'apple', duration_ms: 2 }),
  toolResult(1011, 'toolu_read'),
  assistant(2000, 'msg_2', 'apple'),
  result(2005),
];

const AGENT = {
  name: 'Agent',
  input: { description: 'Read a file', prompt: 'Read a.txt.', subagent_type: 'general-purpose' },
};
const TASK = { type: 'system', task_id: 'task_1', tool_use_id: 'toolu_agent' };
// In the order the CLI sends them for a foreground subagent, which never streams the subagent's last call.
const FOREGROUND_SUBAGENT: RunEvent[] = [
  { ...INIT, t: 100 },
  assistant(2300, 'msg_1', toolUse('toolu_agent', AGENT)),
  hook(2305, 'PreToolUse', 'toolu_agent', AGENT),
  message(2310, { ...TASK, subtype: 'task_started', task_type: 'local_agent', subagent_type: 'general-purpose' }),
  hook(3700, 'PreToolUse', 'toolu_read', READ, { agent_id: 'task_1' }),
  assistant(3701, 'msg_2', toolUse('toolu_read', READ), 'toolu_agent'),
  hook(3710, 'PostToolUse', 'toolu_read', READ, { agent_id: 'task_1', tool_response: 'apple', duration_ms: 3 }),
  toolResult(3711, 'toolu_read', {}, 'toolu_agent'),
  {
    t: 4900,
    kind: 'hook',
    input: { hook_event_name: 'SubagentStop', agent_id: 'task_1', last_assistant_message: 'apple' },
  },
  message(4920, { ...TASK, subtype: 'task_notification', status: 'completed' }),
  hook(4925, 'PostToolUse', 'toolu_agent', AGENT, {
    tool_response: {
      status: 'completed',
      content: [{ type: 'text', text: 'apple' }],
      usage: { input_tokens: 7, output_tokens: 3 },
      resolvedModel: MODEL,
    },
  }),
  toolResult(4930, 'toolu_agent'),
  assistant(6200, 'msg_3', 'apple'),
  result(6205),
];

describe('claude-agent-sdk run', () => {
  let spans: Span[];
  let events: Event[];
  let client: TestClient;

  beforeEach(() => {
    ({ spans, events, client } = setUpClient());
  });

  afterEach(() => {
    tearDownClient();
  });

  function rows(): Row[] {
    return spanTree(spans).map(node => [node.name, node.parent, node.status, node.start, node.end]);
  }

  function replayRows(runEvents: RunEvent[], messageLagMs: number): Row[] {
    spans.length = 0;
    replay(runEvents, { messageLagMs });
    return rows();
  }

  function rootSpan(): ReturnType<typeof spanToStaticSpanJSON> {
    return onlySpan(spans, span => span.data[SENTRY_OP] === GEN_AI_INVOKE_AGENT && !span.parent_span_id);
  }

  async function exceptions(): Promise<unknown[]> {
    await client.flush();
    return events.filter(event => event.exception).map(event => event.exception?.values?.[0]);
  }

  it('keeps a conversation id the app set over the session id', () => {
    getIsolationScope().setConversationId('support-ticket-4711');

    replay(ONE_READ);

    const ids = spans.map(span => spanToStaticSpanJSON(span).data[GEN_AI_CONVERSATION_ID]);
    expect(ids).toHaveLength(4);
    expect(new Set(ids)).toEqual(new Set(['support-ticket-4711']));
  });

  it('records no synthetic last subagent call when `forwardSubagentText` streams it', () => {
    replay(FOREGROUND_SUBAGENT, { queryOptions: { forwardSubagentText: true } });

    const chats = spans.filter(span => spanToStaticSpanJSON(span).data[SENTRY_OP] === GEN_AI_CHAT);
    expect(chats).toHaveLength(3);
  });

  it('ends a tool `interrupt()` stopped as cancelled, and captures nothing', async () => {
    replay([
      INIT,
      assistant(10, 'msg_1', toolUse('toolu_read', READ)),
      hook(11, 'PreToolUse', 'toolu_read', READ),
      hook(20, 'PostToolUseFailure', 'toolu_read', READ, { error: 'Interrupted', is_interrupt: true }),
      result(),
    ]);

    expect(rows()).toContainEqual(['execute_tool Read', 'invoke_agent claude_code', 'cancelled', 11, 20]);
    expect(await exceptions()).toEqual([]);
  });

  it('sets the arguments and result a Post hook brings when the tool span starts', () => {
    const atStart: Record<string, unknown>[] = [];

    replay(ONE_READ, {
      options: {
        recordInputs: true,
        recordOutputs: true,
        onSpanStart: (span, call) => {
          if (call.operation === 'execute_tool') {
            atStart.push({ ...spanToStaticSpanJSON(span).data });
          }
        },
      },
    });

    expect(atStart).toEqual([
      expect.objectContaining({
        [GEN_AI_TOOL_CALL_ARGUMENTS]: '{"file_path":"/workspace/a.txt"}',
        [GEN_AI_TOOL_CALL_RESULT]: 'apple',
      }),
    ]);
  });

  it('keeps the chat that requested a tool before the tool when the app reads messages late', () => {
    const live = replayRows(ONE_READ, 0);

    // Only the times that come from reads move: the start of the first chat (`init`), the end of the last
    // chat and the turn.
    expect(replayRows(ONE_READ, 20)).toEqual([
      ['invoke_agent claude_code', undefined, 'ok', 0, 2025],
      ['chat claude-haiku-5-5', 'invoke_agent claude_code', 'ok', 120, 1005],
      ['execute_tool Read', 'invoke_agent claude_code', 'ok', 1008, 1010],
      ['chat claude-haiku-5-5', 'invoke_agent claude_code', 'ok', 1010, 2020],
    ]);
    expect(live).toEqual([
      ['invoke_agent claude_code', undefined, 'ok', 0, 2005],
      ['chat claude-haiku-5-5', 'invoke_agent claude_code', 'ok', 100, 1000],
      ['execute_tool Read', 'invoke_agent claude_code', 'ok', 1008, 1010],
      ['chat claude-haiku-5-5', 'invoke_agent claude_code', 'ok', 1010, 2000],
    ]);
  });

  // At 5000 ms the `Agent` call's Post hook and SubagentStop come before `task_started` is read.
  it.each([2000, 5000])('times a subagent from live hooks when the app reads messages %i ms late', lag => {
    const shape = (tree: Row[]): unknown[] => tree.map(([name, parent, status]) => [name, parent, status]);
    const subagent = (tree: Row[]): Row[] =>
      tree.filter(
        ([name, parent]) => name === 'invoke_agent general-purpose' || parent === 'invoke_agent general-purpose',
      );
    const live = replayRows(FOREGROUND_SUBAGENT, 0);

    const late = replayRows(FOREGROUND_SUBAGENT, lag);

    expect(shape(late)).toEqual(shape(live));
    // The subagent ends at SubagentStop rather than at `task_notification`, both live.
    expect(subagent(late)).toEqual([
      ['chat claude-haiku-5-5', 'invoke_agent general-purpose', 'ok', 2305, 3700],
      ['invoke_agent general-purpose', 'execute_tool Agent', 'ok', 2305, 4900],
      ['execute_tool Read', 'invoke_agent general-purpose', 'ok', 3707, 3710],
      ['chat claude-haiku-5-5', 'invoke_agent general-purpose', 'ok', 3710, 4900],
    ]);
    expect(subagent(live)).toContainEqual(['invoke_agent general-purpose', 'execute_tool Agent', 'ok', 2305, 4920]);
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

  it('counts an `interrupt()` only for the turn it stopped', () => {
    const write = { name: 'Write', input: { file_path: '/workspace/out.txt', content: 'hi' } };
    replay([
      INIT,
      { t: 1, kind: 'interrupt' },
      result(2, STOPPED),
      { ...INIT, t: 3 },
      assistant(10, 'msg_1', toolUse('toolu_write', write)),
      hook(11, 'PreToolUse', 'toolu_write', write),
      toolResult(20, 'toolu_write', { content: 'Denied', is_error: true }),
      result(),
    ]);

    expect(spanTree(spans).find(node => node.name === 'execute_tool Write')?.status).toBe('permission_denied');
  });

  it('keeps the outcome of a tool that finished before the app stopped reading its request', async () => {
    replay([
      { ...INIT, t: 100 },
      hook(1000, 'PreToolUse', 'toolu_read', READ),
      hook(1100, 'PostToolUse', 'toolu_read', READ, { tool_response: 'apple' }),
      hook(1050, 'PreToolUse', 'toolu_bash', BASH),
      hook(1200, 'PostToolUseFailure', 'toolu_bash', BASH, { error: 'exit code 1' }),
      { t: 1300, kind: 'error', error: 'closed' },
    ]);
    await client.flush();

    expect(
      spanTree(spans)
        .filter(span => span.name.startsWith('execute_tool'))
        .map(span => [span.name, span.status, span.end]),
    ).toEqual([
      ['execute_tool Read', 'ok', 1100],
      ['execute_tool Bash', 'internal_error', 1200],
    ]);
    expect(events.filter(event => event.exception)).toHaveLength(1);
  });

  it('starts the next chat after the last of several parallel tools when the app reads messages late', () => {
    replay(
      [
        { ...INIT, t: 100 },
        assistant(1000, 'msg_1', toolUse('toolu_bash', BASH)),
        assistant(1001, 'msg_1', toolUse('toolu_read', READ)),
        hook(1005, 'PreToolUse', 'toolu_bash', BASH),
        hook(1005, 'PreToolUse', 'toolu_read', READ),
        hook(1100, 'PostToolUse', 'toolu_read', READ, { tool_response: 'apple' }),
        hook(1500, 'PostToolUse', 'toolu_bash', BASH, { tool_response: 'done' }),
        toolResult(1501, 'toolu_read'),
        toolResult(1502, 'toolu_bash'),
        assistant(2500, 'msg_2'),
        result(2505),
      ],
      { messageLagMs: 600 },
    );

    const chats = spanTree(spans).filter(span => span.name.startsWith('chat'));
    expect(chats.map(chat => chat.start)).toEqual([700, 1500]);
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

  it('ends a chat when the model stops, not when a tool it requested earlier starts', () => {
    const event = (t: number, fields: Record<string, unknown>): MessageEvent =>
      message(t, { type: 'stream_event', event: fields });
    replay([
      INIT,
      event(10, { type: 'message_start', message: { id: 'msg_1', model: MODEL } }),
      hook(100, 'PreToolUse', 'toolu_read', READ),
      assistant(101, 'msg_1', toolUse('toolu_read', READ)),
      assistant(5000, 'msg_1', toolUse('toolu_bash', BASH)),
      event(5002, { type: 'message_stop' }),
      result(6000),
    ]);

    expect(rows().find(([name]) => name.startsWith('chat'))?.[4]).toBe(5001);
  });

  it('keeps a finished chat ok when the next model call fails', () => {
    replay([
      INIT,
      assistant(10, 'msg_1', toolUse('toolu_read', READ)),
      hook(11, 'PreToolUse', 'toolu_read', READ),
      hook(12, 'PostToolUse', 'toolu_read', READ, { tool_response: 'apple' }),
      toolResult(13, 'toolu_read'),
      message(20, { type: 'assistant', error: 'rate_limit', message: { id: 'msg_2', model: '<synthetic>' } }),
      result(30, { is_error: true }),
    ]);

    expect(rows().find(([name]) => name.startsWith('chat'))?.[2]).toBe('ok');
  });

  it.each(['Agent', 'SendMessage'])('starts a subagent with its `%s` call when the app reads messages late', name => {
    const call = { ...AGENT, name };
    replay(
      [
        INIT,
        assistant(10, 'msg_1', toolUse('toolu_agent', call)),
        hook(11, 'PreToolUse', 'toolu_agent', call),
        message(12, { ...TASK, subtype: 'task_started', task_type: 'local_agent', subagent_type: 'general-purpose' }),
        hook(15, 'PostToolUse', 'toolu_agent', call, { tool_response: { status: 'async_launched' }, duration_ms: 1 }),
        message(20, { ...TASK, subtype: 'task_notification', status: 'completed' }),
        result(30),
      ],
      { messageLagMs: 100 },
    );

    const starts = rows().map(([span, parent, , start]) => [span, parent, start]);
    expect(starts).toContainEqual([`execute_tool ${name}`, 'invoke_agent claude_code', 11]);
    expect(starts).toContainEqual(['invoke_agent general-purpose', `execute_tool ${name}`, 11]);
  });

  it('gives a resumed subagent its own span when the app reads messages late', () => {
    const task = (t: number, subtype: string, toolUseId: string): MessageEvent =>
      message(t, {
        ...TASK,
        subtype,
        tool_use_id: toolUseId,
        task_type: 'local_agent',
        subagent_type: 'general-purpose',
        status: 'completed',
      });
    const sendMessage = { name: 'SendMessage', input: { to: TASK.task_id, message: 'Read it again.' } };
    const ofSubagent = { agent_id: TASK.task_id };
    replay(
      [
        INIT,
        assistant(10, 'msg_1', toolUse('toolu_agent', AGENT)),
        hook(11, 'PreToolUse', 'toolu_agent', AGENT),
        task(12, 'task_started', 'toolu_agent'),
        hook(13, 'PostToolUse', 'toolu_agent', AGENT, { tool_response: { status: 'async_launched' } }),
        task(20, 'task_notification', 'toolu_agent'),
        // The app reads everything above before the subagent is resumed.
        assistant(1000, 'msg_2', toolUse('toolu_send', sendMessage)),
        hook(1001, 'PreToolUse', 'toolu_send', sendMessage),
        task(1002, 'task_started', 'toolu_send'),
        hook(1003, 'PostToolUse', 'toolu_send', sendMessage, { tool_response: 'sent' }),
        hook(1010, 'PreToolUse', 'toolu_read', READ, ofSubagent),
        hook(1012, 'PostToolUse', 'toolu_read', READ, { ...ofSubagent, tool_response: 'apple' }),
        task(1020, 'task_notification', 'toolu_send'),
        result(1030),
      ],
      { messageLagMs: 100 },
    );

    const names = rows().map(([name, parent]) => [name, parent]);
    expect(names.filter(([name]) => name === 'invoke_agent general-purpose')).toEqual([
      ['invoke_agent general-purpose', 'execute_tool Agent'],
      ['invoke_agent general-purpose', 'execute_tool SendMessage'],
    ]);
    const read = onlySpan(spans, span => span.description === 'execute_tool Read');
    const send = onlySpan(spans, span => span.description === 'execute_tool SendMessage');
    const resumed = onlySpan(spans, span => span.parent_span_id === send.span_id);
    expect(read.parent_span_id).toBe(resumed.span_id);
  });

  it('reports the tool errors of agents that never get a `task_started` before the query ends', () => {
    const failures = Array.from({ length: MAX_TRACKED_CLAUDE_AGENT_SDK_ENTRIES + 1 }, (_, index) =>
      hook(10, 'PostToolUseFailure', `toolu_${index}`, BASH, { agent_id: 'workflow_agent', error: 'exit code 1' }),
    );
    const ended: number[] = [];
    client.on('spanEnd', () => ended.push(spans.length));

    replay([INIT, ...failures, { t: 20, kind: 'interrupt' }], { onEventsDone: () => ended.push(-1) });

    expect(ended.indexOf(-1)).toBe(1);
  });

  it('leaves file data out of a recorded tool result', () => {
    const response = {
      type: 'image',
      file: { base64: 'aGVsbG8=', type: 'image/png', originalSize: 5 },
      content: [
        { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } },
        { type: 'text', data: 'kept' },
      ],
    };
    replay(
      [
        INIT,
        assistant(10, 'msg_1', toolUse('toolu_read', READ)),
        hook(12, 'PostToolUse', 'toolu_read', READ, { tool_response: response }),
        result(),
      ],
      { options: { recordOutputs: true } },
    );

    const recorded = onlySpan(spans, span => span.description === 'execute_tool Read').data[GEN_AI_TOOL_CALL_RESULT];
    expect(JSON.parse(String(recorded))).toEqual({
      type: 'image',
      file: { base64: BLOB_SUBSTITUTE, type: 'image/png', originalSize: 5 },
      content: [
        { type: 'image', data: BLOB_SUBSTITUTE, mimeType: 'image/png' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: BLOB_SUBSTITUTE } },
        { type: 'text', data: 'kept' },
      ],
    });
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
