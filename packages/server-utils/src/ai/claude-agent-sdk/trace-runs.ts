import type { Span } from '@sentry/core';
import { _INTERNAL_setSpanForScope, getCurrentScope, isObjectLike, stringify } from '@sentry/core';
import { GEN_AI_INPUT_MESSAGES } from '@sentry/conventions/attributes';
import type { GenAiOptions } from '../core/utils';
import { getErrorStatus } from '../core/utils';
import { traceModelCalls } from './model-calls';
import { recordRunMessage, startRunSpan } from './run';
import { traceTools } from './tools';
import type { ClaudeMessage, ClaudeQueryParams } from './types';

/**
 * Traces the runs of one `query()` call. It has more than one when the app sends messages through an iterable prompt,
 * or when a subagent finishes in the background and the agent reads its report.
 *
 * Call it inside the context that `query()` runs in. `endFirstRun` ends `firstRun`, the span of that context.
 */
export function traceRuns(
  firstRun: Span,
  endFirstRun: (error?: unknown) => void,
  params: ClaudeQueryParams,
  recording: Required<GenAiOptions>,
  prompts: unknown[],
): { onMessage: (message: ClaudeMessage) => void; onEnd: (error?: unknown) => void } {
  // The SDK calls all hooks and in-process tools in this context, so its span has to be the current run.
  const queryScope = getCurrentScope();
  const modelCalls = traceModelCalls(params, recording);
  const tools = traceTools(params, recording);
  let run: Span | undefined = firstRun;

  function endRun(error?: unknown): void {
    modelCalls.onRunEnd();
    tools.onRunEnd();
    if (run === firstRun) {
      endFirstRun(error);
    } else if (run) {
      if (error !== undefined) {
        run.setStatus(getErrorStatus(params.options?.abortController?.signal));
      }
      run.end();
    }
    run = undefined;
  }

  return {
    onMessage(message) {
      if (message.type === 'conversation_reset' || message.subtype === 'compact_boundary') {
        modelCalls.onHistoryReset(message);
      }
      // Every run begins with an `init` message.
      if (message.type === 'system' && message.subtype === 'init') {
        if (!run) {
          run = startRunSpan({ options: params.options }, recording.recordInputs);
          _INTERNAL_setSpanForScope(queryScope, run);
        }
        // The first run answers the first message. A later run answers all messages that came in before it.
        const inputs = prompts.splice(0, run === firstRun ? 1 : prompts.length);
        if (inputs.length) {
          run.setAttribute(GEN_AI_INPUT_MESSAGES, stringify(inputs));
        }
        modelCalls.onRunStart(message, inputs);
      }
      if (run) {
        modelCalls.onMessage(message, run);
      }
      // A subagent in the background goes on between two runs.
      tools.onMessage(message, run);
      if (run && recordRunMessage(run, message, recording)) {
        endRun();
      }
    },
    onEnd(error) {
      endRun(error);
      tools.onQueryEnd();
    },
  };
}

/** Adds the messages that the SDK reads from an iterable prompt to `prompts`. */
export function observePrompt(prompt: unknown, prompts: unknown[]): unknown {
  if (!isObjectLike(prompt) || !(Symbol.asyncIterator in prompt)) {
    return prompt;
  }
  const messages = prompt as unknown as AsyncIterable<ClaudeMessage>;

  return (async function* () {
    for await (const message of messages) {
      if (message?.message) {
        prompts.push({ role: message.message.role, content: message.message.content });
      }
      yield message;
    }
  })();
}
