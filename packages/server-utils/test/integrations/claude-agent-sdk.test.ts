import type { Event } from '@sentry/core';
import { getMainCarrier, GLOBAL_OBJ, setCurrentClient } from '@sentry/core';
import * as diagnosticsChannel from 'node:diagnostics_channel';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { claudeAgentSdkIntegration } from '../../src/integrations/claude-agent-sdk';
import { CHANNELS } from '../../src/orchestrion/channels';
import { getDefaultTestClientOptions, TestClient } from '../mocks/client';

type Context = { arguments: unknown[]; result?: unknown; error?: unknown };

const channel = diagnosticsChannel.tracingChannel<Context>(CHANNELS.CLAUDE_AGENT_SDK_QUERY);

function fakeQuery(): { next: () => Promise<unknown> } & AsyncIterable<unknown> {
  return {
    next: async () => ({ done: true, value: undefined }),
    async *[Symbol.asyncIterator]() {},
  };
}

describe('claudeAgentSdkIntegration', () => {
  beforeAll(() => {
    GLOBAL_OBJ.__SENTRY_ORCHESTRION__ = { runtime: ['@anthropic-ai/claude-agent-sdk'] };
    claudeAgentSdkIntegration().setup!(new TestClient(getDefaultTestClientOptions()));
  });

  afterAll(() => {
    delete GLOBAL_OBJ.__SENTRY_ORCHESTRION__;
    getMainCarrier().__SENTRY__ = undefined;
  });

  it('gives an unsampled query only the failure hook, which still captures tool errors', async () => {
    getMainCarrier().__SENTRY__ = undefined;
    const client = new TestClient(getDefaultTestClientOptions({ tracesSampleRate: 0 }));
    setCurrentClient(client);
    client.init();
    const events: Event[] = [];
    TestClient.sendEventCalled = event => events.push(event);
    const query = fakeQuery();
    const { next } = query;
    const context: Context = { arguments: [{ prompt: 'Summarize README.md', options: { model: 'haiku' } }] };

    channel.traceSync(() => query, context);

    const options = (context.arguments[0] as { options: Record<string, unknown> }).options;
    const hooks = options.hooks as Record<string, Array<{ hooks: Array<(input: unknown, id: string) => unknown> }>>;
    expect(Object.keys(hooks)).toEqual(['PostToolUseFailure']);
    expect(options.includePartialMessages).toBeUndefined();
    expect(query.next).toBe(next);

    const failure = { hook_event_name: 'PostToolUseFailure', tool_name: 'Read', tool_use_id: 'toolu_1' };
    await hooks.PostToolUseFailure![0]!.hooks[0]!({ ...failure, error: 'File does not exist.' }, 'toolu_1');
    await hooks.PostToolUseFailure![0]!.hooks[0]!(
      { ...failure, tool_use_id: 'toolu_2', is_interrupt: true },
      'toolu_2',
    );
    await client.flush();
    TestClient.sendEventCalled = undefined;

    // An unsampled run records no tool output, and the error text is tool output.
    expect(events.map(event => event.exception?.values?.[0]?.value)).toEqual(['Tool Read failed']);
  });
});
