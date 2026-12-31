import { describe, expect, it, vi } from 'vitest';
import { canInstrumentHooks, instrumentQueryParams } from '../../../../../src/ai/claude-agent-sdk/options';
import type { ClaudeAgentSdkQueryParams } from '../../../../../src/ai/claude-agent-sdk/types';

type Matcher = { matcher?: string; hooks: Array<(...args: unknown[]) => Promise<unknown>> };

const userPreToolUse: Matcher = { matcher: 'Bash', hooks: [async () => ({ decision: 'block' })] };

function mergedHooks(hooks: unknown, handler: Parameters<typeof instrumentQueryParams>[1] = vi.fn()): unknown {
  const params: ClaudeAgentSdkQueryParams = { prompt: 'hi', options: { hooks } };
  return instrumentQueryParams(params, handler, true).params.options?.hooks;
}

describe('hook merging', () => {
  it('adds one matcher without `matcher` after the app matchers of each observed event', () => {
    const merged = mergedHooks({ PreToolUse: [userPreToolUse] }) as Record<string, Matcher[]>;

    expect(Object.keys(merged)).toEqual(['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'SubagentStop']);
    expect(merged.PreToolUse).toHaveLength(2);
    expect(merged.PreToolUse?.[0]).toBe(userPreToolUse);
    const ours = merged.PreToolUse?.[1];
    expect(ours?.matcher).toBeUndefined();
    expect(ours?.hooks).toHaveLength(1);
    expect(merged.PostToolUse).toEqual([ours]);
    expect(merged.PostToolUseFailure).toEqual([ours]);
    expect(merged.SubagentStop).toEqual([ours]);
  });

  it('leaves an event whose value is not an array for the SDK to reject, and merges the others', () => {
    const merged = mergedHooks({ PreToolUse: userPreToolUse }) as Record<string, unknown>;

    expect(merged.PreToolUse).toBe(userPreToolUse);
    expect(merged.PostToolUse).toHaveLength(1);
  });

  it.each([null, 'PreToolUse', 42])('cannot instrument hooks that are %j', hooks => {
    expect(canInstrumentHooks(hooks)).toBe(false);
  });

  it('marks its matchers, so merged hooks are recognized and not merged again', () => {
    const merged = mergedHooks({ PreToolUse: [userPreToolUse] });

    expect(canInstrumentHooks(merged)).toBe(false);
    expect(canInstrumentHooks({ PreToolUse: [userPreToolUse] })).toBe(true);
    expect(canInstrumentHooks(undefined)).toBe(true);
  });

  it('resolves to an empty object when the handler throws', async () => {
    const merged = mergedHooks(undefined, () => {
      throw new Error('span state broke');
    }) as Record<string, Matcher[]>;

    await expect(merged.PostToolUse?.[0]?.hooks[0]?.({})).resolves.toEqual({});
  });
});

describe('instrumentQueryParams', () => {
  it('returns a copy and leaves the params of the app unchanged', () => {
    const options = { model: 'haiku', hooks: { PreToolUse: [userPreToolUse] } };
    const params = { prompt: 'Summarize README.md', options };

    const result = instrumentQueryParams(params, vi.fn(), true);

    expect(result.params).not.toBe(params);
    expect(result.params.prompt).toBe('Summarize README.md');
    expect(result.params.options?.model).toBe('haiku');
    expect(params).toEqual({
      prompt: 'Summarize README.md',
      options: { model: 'haiku', hooks: { PreToolUse: [userPreToolUse] } },
    });
  });
});
