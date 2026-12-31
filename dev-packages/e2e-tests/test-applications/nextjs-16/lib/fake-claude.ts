import type { SpawnedProcess, SpawnOptions } from '@anthropic-ai/claude-agent-sdk';
import { EventEmitter } from 'node:events';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';

const SESSION_ID = '00000000-0000-4000-8000-000000000001';
const MODEL = 'claude-haiku-5-5';
const TOOL_USE_ID = 'toolu_01';
const TOOL_INPUT = { file_path: '/workspace/a.txt' };

type HookMatcher = { hookCallbackIds: string[] };

/**
 * A stand-in for the Claude Code CLI, for `options.spawnClaudeCodeProcess`. It speaks the CLI's
 * stream-json protocol in-process and plays one run: a `Read` tool call, then a text reply.
 */
export function spawnFakeClaude(_options: SpawnOptions): SpawnedProcess {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const emitter = new EventEmitter();
  const pending = new Map<string, () => void>();
  let hooks: Record<string, HookMatcher[]> = {};
  let exitCode: number | null = null;
  let killed = false;
  let nextId = 0;
  let onUserMessage: () => void;
  const userMessage = new Promise<void>(resolve => (onUserMessage = resolve));
  let onStdinEnd: () => void;
  const stdinEnded = new Promise<void>(resolve => (onStdinEnd = resolve));

  const write = (obj: unknown): void => {
    if (!stdout.writableEnded) stdout.write(`${JSON.stringify(obj)}\n`);
  };

  const exit = (code: number | null, signal: NodeJS.Signals | null = null): void => {
    if (stdout.writableEnded) return;
    stdout.end();
    setImmediate(() => {
      exitCode = code;
      emitter.emit('exit', code, signal);
    });
  };

  const fireHook = (event: string, input: Record<string, unknown>): Promise<unknown> => {
    const callbackIds = (hooks[event] ?? []).flatMap(matcher => matcher.hookCallbackIds);
    return Promise.all(
      callbackIds.map(
        callback_id =>
          new Promise<void>(resolve => {
            const request_id = `fake_${++nextId}`;
            pending.set(request_id, resolve);
            write({
              type: 'control_request',
              request_id,
              request: {
                subtype: 'hook_callback',
                callback_id,
                tool_use_id: TOOL_USE_ID,
                input: { session_id: SESSION_ID, cwd: '/workspace', hook_event_name: event, ...input },
              },
            });
          }),
      ),
    );
  };

  createInterface({ input: stdin }).on('line', line => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    if (msg.type === 'control_response') {
      pending.get(msg.response.request_id)?.();
      pending.delete(msg.response.request_id);
    } else if (msg.type === 'control_request') {
      if (msg.request.subtype === 'initialize') hooks = msg.request.hooks ?? {};
      write({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: msg.request_id,
          // The SDK ends the session unless the CLI confirms the fields it sent in `initialize`.
          response:
            msg.request.subtype === 'initialize'
              ? {
                  commands: [],
                  agents: [],
                  models: [],
                  account: {},
                  output_style: 'default',
                  available_output_styles: ['default'],
                  claude_code_version: '2.1.358',
                  hooks_applied: true,
                  hook_on_failure_supported: true,
                  settings_applied: true,
                  managed_settings_applied: true,
                  disallowed_tools_applied: true,
                  additional_directories_applied: true,
                  mcp_servers_applied: true,
                  plugins_applied: true,
                }
              : {},
        },
      });
    } else if (msg.type === 'user') {
      onUserMessage();
    }
  });
  stdin.on('finish', () => {
    for (const resolve of pending.values()) resolve();
    pending.clear();
    onStdinEnd();
  });

  const assistant = (id: string, content: unknown[]): unknown => ({
    type: 'assistant',
    message: {
      model: MODEL,
      id,
      type: 'message',
      role: 'assistant',
      content,
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 2, output_tokens: 16 },
    },
    parent_tool_use_id: null,
    session_id: SESSION_ID,
    uuid: `${id}-uuid`,
  });

  (async () => {
    await userMessage;
    write({
      type: 'system',
      subtype: 'init',
      cwd: '/workspace',
      session_id: SESSION_ID,
      tools: ['Read'],
      mcp_servers: [],
      model: MODEL,
      permissionMode: 'default',
      slash_commands: [],
      apiKeySource: 'none',
      claude_code_version: '2.1.358',
      output_style: 'default',
      agents: [],
      skills: [],
      plugins: [],
      uuid: 'init-uuid',
    });
    write(assistant('msg_1', [{ type: 'tool_use', id: TOOL_USE_ID, name: 'Read', input: TOOL_INPUT }]));
    await fireHook('PreToolUse', { tool_name: 'Read', tool_input: TOOL_INPUT, tool_use_id: TOOL_USE_ID });
    await fireHook('PostToolUse', {
      tool_name: 'Read',
      tool_input: TOOL_INPUT,
      tool_response: 'apple banana cherry',
      tool_use_id: TOOL_USE_ID,
    });
    write({
      type: 'user',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: TOOL_USE_ID, content: 'apple' }] },
      parent_tool_use_id: null,
      session_id: SESSION_ID,
      uuid: 'tool-result-uuid',
    });
    write(assistant('msg_2', [{ type: 'text', text: 'apple' }]));
    write({
      type: 'result',
      subtype: 'success',
      is_error: false,
      duration_ms: 10,
      duration_api_ms: 8,
      num_turns: 2,
      result: 'apple',
      stop_reason: 'end_turn',
      session_id: SESSION_ID,
      total_cost_usd: 0.001,
      usage: { input_tokens: 4, output_tokens: 32 },
      modelUsage: {},
      permission_denials: [],
      uuid: 'result-uuid',
    });
    // Like the CLI, keep running until the SDK closes stdin after the result.
    await stdinEnded;
    exit(0);
  })().catch(error => {
    emitter.emit('error', error);
    exit(1);
  });

  return {
    stdin,
    stdout,
    get killed() {
      return killed;
    },
    get exitCode() {
      return exitCode;
    },
    kill(signal: NodeJS.Signals) {
      killed = true;
      exit(null, signal);
      return true;
    },
    on: (event: string, listener: (...args: unknown[]) => void) => void emitter.on(event, listener),
    once: (event: string, listener: (...args: unknown[]) => void) => void emitter.once(event, listener),
    off: (event: string, listener: (...args: unknown[]) => void) => void emitter.off(event, listener),
  } as SpawnedProcess;
}
