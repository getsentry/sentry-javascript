export const CLAUDE_AGENT_SDK_INTEGRATION_NAME = 'ClaudeAgentSdk' as const;

export const CLAUDE_AGENT_SDK_ORIGIN = 'auto.ai.claude_agent_sdk';

/** The agent name of the main loop when `options.agent` names none. */
export const DEFAULT_AGENT_NAME = 'claude_code';

/** The hook events we add a matcher to. Each one exists from 0.2.113. */
export const INSTRUMENTED_HOOK_EVENTS = ['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'SubagentStop'] as const;

/** The `model` of the assistant messages Claude Code makes itself, such as API error notices. */
export const SYNTHETIC_MODEL = '<synthetic>';

/** The tool that starts a subagent. Claude Code before 2.1.63 named it `Task`. */
export const SUBAGENT_TOOL_NAMES: ReadonlySet<unknown> = new Set(['Agent', 'Task']);

/** The tools that start or resume a subagent, whose span goes under theirs. */
export const SUBAGENT_PARENT_TOOL_NAMES: ReadonlySet<unknown> = new Set(['Agent', 'Task', 'SendMessage']);

/**
 * Marks our hook matchers, so options that already carry them don't get a second set.
 * `Symbol.for`, so that two copies of the Sentry SDK in one process see each other's matchers.
 */
export const CLAUDE_AGENT_SDK_HOOK_BRAND = Symbol.for('sentry.claude-agent-sdk.hook');

/**
 * Cap on the tools, subagents and contexts one run tracks. Ended entries stay, so late events for them are
 * ignored, and the cap bounds a long session.
 */
export const MAX_TRACKED_CLAUDE_AGENT_SDK_ENTRIES = 1000;
