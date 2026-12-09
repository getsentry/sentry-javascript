import type { Scope } from '@sentry/core';
import {
  addNonEnumerableProperty,
  captureException,
  getCurrentScope,
  getDefaultIsolationScope,
  isError,
  isObjectLike,
  SPAN_STATUS_ERROR,
  startNewTrace,
  withActiveSpan,
} from '@sentry/core';
import { GEN_AI_CONVERSATION_ID } from '@sentry/conventions/attributes';
import type { GenAiSpanHooks } from '../core/span-hooks';
import type { GenAiCallOptions } from '../core/utils';
import { setPiAiDriverOptions } from '../pi-ai/recording';
import type { PiAssistantMessage } from '../pi-ai/types';
import { PI_DURABLE_ORIGIN, PI_TASK } from './constants';
import type { PiRuns } from './runs';
import { createRuns, endRun, observeRunControl, readProviderSessionId, startRun, toSentryConversationId } from './runs';
import {
  createPiDurableTelemetry,
  getAppConversationId,
  getTraceCarrier,
  setInferredConversationId,
} from './telemetry';
import { instrumentTool, instrumentToolPhase } from './tools';
import type {
  PiDurableCallInfo,
  PiHarness,
  PiHarnessOptions,
  PiPhaseHandler,
  PiRegistryReader,
  PiRegistrySnapshot,
  PiTask,
  PiTaskRuntime,
  PiTool,
  PiToolTaskInput,
  PiToolExecutionResult,
} from './types';
import { withCleanScopes } from '../../utils/withCleanScopes';
import { bound } from './utils';

/**
 * The span hooks run for the `gen_ai.chat` spans of the model requests, which pi-ai reports, and for
 * the tool spans. `onSpanStart` runs in the scopes of the task phase, not in those of the code that
 * submitted the input. `onSpanEnd` gets the `AssistantMessage` of a model request, and what
 * `tool.execute()` returned for a tool call. A tool call still running when the Harness closes does
 * not run `onSpanEnd`.
 */
export type PiDurableOptions = GenAiCallOptions<PiDurableCallInfo> &
  GenAiSpanHooks<PiDurableCallInfo, PiAssistantMessage | PiToolExecutionResult>;

const INSTRUMENTED = Symbol.for('sentry.pi-durable.instrumented');
const RUNS = Symbol.for('sentry.pi-durable.runs');

/**
 * Return pi-durable `HarnessOptions` whose task phases and tool calls are traced. The caller's
 * `registry` object is wrapped, never modified. The result has the caller's options as prototype:
 * pi-durable reads `settings`, `env` and `conversationCreated` at every use, so they stay live,
 * getters included.
 *
 * Spans:
 * - `gen_ai.invoke_agent` for each run, or a child of the tool call that created the conversation
 *   for a subagent. With pi-durable 1.4.0 and later, a run continues the trace of the span that was
 *   active when its input was submitted, also in another process or after a restart. A run with no
 *   such span starts a new trace;
 * - `gen_ai.chat` for each model request, under its run, from `piAiIntegration`;
 * - `gen_ai.execute_tool` for each tool call, under its run.
 *
 * The scheduler starts task phases from whichever async context last woke it, often an unrelated
 * request. Every phase therefore runs in its run's own scopes and trace, never in the ones it
 * inherits.
 *
 * An input also carries the conversation id that the app set with `Sentry.setConversationId()` where
 * it submitted the input. Its run uses that id instead of the session id of pi-durable.
 *
 * An app that passes its own `telemetry` keeps it. Its runs start new traces and do not get the
 * conversation id of the app.
 *
 * pi-durable has no agent name. `agentName` is the name a framework on top of it, such as `PiHarness`
 * of Cloudflare's Agents SDK or Flue, gives the agent of the conversations that no tool call created.
 * `origin` is the origin of that framework, for the run and tool spans and for the errors captured in
 * the Harness.
 */
export function instrumentPiDurableHarnessOptions<T extends PiHarnessOptions>(
  harnessOptions: T,
  options: PiDurableOptions = {},
  agentName?: string,
  origin: string = PI_DURABLE_ORIGIN,
): T {
  if (!harnessOptions || (harnessOptions as Record<symbol, unknown>)[INSTRUMENTED]) {
    return harnessOptions;
  }

  const runs = createRuns(agentName, origin);
  const own = (value: unknown): PropertyDescriptor => ({ value, enumerable: true, configurable: true, writable: true });
  const instrumented: T = Object.create(harnessOptions, {
    ...(harnessOptions.registry ? { registry: own(instrumentRegistry(harnessOptions.registry, options, runs)) } : {}),
    // pi-durable passes failures of extension code here, such as a throwing hook, and keeps going.
    // Only an app that passed its own `onReport` gets a chance to handle them.
    // pi-durable 1.5.0 and later pass a report object that holds the error, earlier versions the error.
    onReport: own((report: unknown, ...rest: unknown[]) => {
      const error = isObjectLike(report) && isError(report.error) ? report.error : report;
      captureException(error, { mechanism: { handled: !!harnessOptions.onReport, type: origin } });
      harnessOptions.onReport?.(report, ...rest);
    }),
    ...(harnessOptions.telemetry
      ? {}
      : { telemetry: own(createPiDurableTelemetry(id => runs.owners.get(id) !== undefined)) }),
  });
  addNonEnumerableProperty(instrumented, INSTRUMENTED, true);
  addNonEnumerableProperty(instrumented, RUNS, runs);
  return instrumented;
}

/**
 * End the open runs and tool calls of `harness` when it closes. Closing stops the scheduler without
 * settling the inputs in flight, so nothing else would end their spans, and the maps that track
 * them would keep the spans for the lifetime of the process. A run whose ending commit is still in
 * flight ends with that commit's status.
 */
export function endRunsOnClose(harnessOptions: PiHarnessOptions, harness: unknown): void {
  const runs = (harnessOptions as Record<symbol, unknown>)[RUNS] as PiRuns | undefined;
  const closable = harness as PiHarness | undefined;
  if (!runs || typeof closable?.subscribeClose !== 'function') {
    return;
  }
  closable.subscribeClose(() => {
    for (const run of runs.active.values()) {
      endRun(run, runs, run.pendingEnd ? run.pendingEnd.status : { code: SPAN_STATUS_ERROR, message: 'cancelled' });
    }
    for (const calls of runs.toolCalls.values()) {
      for (const call of calls) {
        if (call.endTimestamp === undefined) {
          call.span.setStatus({ code: SPAN_STATUS_ERROR, message: 'cancelled' });
        }
        call.onSpanEnd?.();
        call.span.end(call.endTimestamp);
      }
    }
    runs.toolCalls.clear();
    runs.owners.clear();
  });
}

function instrumentRegistry(registry: PiRegistryReader, options: PiDurableOptions, runs: PiRuns): PiRegistryReader {
  // Cached so identity stays stable: the scheduler hands a task over to a new definition whenever
  // `snapshot().task(kind)` returns a different object than the one it runs.
  const snapshots = new WeakMap<PiRegistrySnapshot, PiRegistrySnapshot>();
  const tasks = new WeakMap<PiTask, PiTask>();
  const tools = new WeakMap<PiTool, PiTool>();

  const wrapTool = (tool: PiTool): PiTool => {
    let wrapped = tools.get(tool);
    if (!wrapped) {
      wrapped = instrumentTool(tool, runs, options);
      tools.set(tool, wrapped);
    }
    return wrapped;
  };

  const wrapTask = (task: PiTask | undefined): PiTask | undefined => {
    if (!task?.definition?.phases) {
      return task;
    }
    let wrapped = tasks.get(task);
    if (!wrapped) {
      const { definition } = task;
      // pi-durable calls a phase on the `phases` object and `abort` on the definition; keep that
      // receiver, so handlers that use `this` work.
      const wrapPhase =
        (phase: PiPhaseHandler, receiver: unknown, isAbort = false): PiPhaseHandler =>
        (taskRecord, runtime, context) =>
          runPhase(
            definition.name,
            taskRecord,
            () => phase.call(receiver, taskRecord, runtime, context),
            runtime,
            context,
            runs,
            wrapTool,
            isAbort,
            options,
          );
      const phases: Record<string, PiPhaseHandler> = {};
      for (const [name, phase] of Object.entries(definition.phases)) {
        phases[name] = typeof phase === 'function' ? wrapPhase(phase, definition.phases) : phase;
      }
      wrapped = {
        ...task,
        definition: {
          ...definition,
          phases,
          ...(typeof definition.abort === 'function' ? { abort: wrapPhase(definition.abort, definition, true) } : {}),
        },
      };
      tasks.set(task, wrapped);
    }
    return wrapped;
  };

  const wrapSnapshot = (snapshot: PiRegistrySnapshot): PiRegistrySnapshot => {
    let wrapped = snapshots.get(snapshot);
    if (!wrapped) {
      wrapped = new Proxy(snapshot, {
        get(target, property) {
          if (property === 'task') {
            return (name: string) => wrapTask(target.task(name));
          }
          if (property === 'tasks') {
            return () => target.tasks().map(task => wrapTask(task));
          }
          return bound(target, property);
        },
      });
      snapshots.set(snapshot, wrapped);
    }
    return wrapped;
  };

  return new Proxy(registry, {
    get(target, property) {
      if (property === 'snapshot') {
        return () => wrapSnapshot(target.snapshot());
      }
      return bound(target, property);
    },
  });
}

function runPhase(
  kind: string,
  task: unknown,
  phase: () => Promise<unknown>,
  runtime: PiTaskRuntime,
  context: unknown,
  runs: PiRuns,
  wrapTool: (tool: PiTool) => PiTool,
  isAbort: boolean,
  options: PiDurableOptions,
): Promise<unknown> {
  const { conversationId } = runtime;
  const isRunWork = kind === PI_TASK.GENERATION || kind === PI_TASK.TOOL;
  // A compaction joins the run it was started for. One started while idle has no run, and its
  // `chat` span becomes the root of a trace of its own. An abort handler ends the run of its task,
  // so it joins that run but never starts one. Tasks of extensions never join a run.
  const run =
    isRunWork || kind === PI_TASK.COMPACTION
      ? (runs.active.get(conversationId) ??
        (isRunWork && !isAbort ? startRun(conversationId, runs, getTraceCarrier(context)) : undefined))
      : undefined;

  // A call that a tool makes with `api.executeTool()`, as a code mode script does, is a `pi.tool`
  // task of its own. Its span belongs under the span of the calling tool.
  const input = kind === PI_TASK.TOOL ? (task as { input?: PiToolTaskInput } | undefined)?.input : undefined;
  const callerSpan =
    input?.kind === 'nested'
      ? runs.toolCalls.get(input.parent)?.find(call => call.callId === input.parentCallId)?.span
      : undefined;

  let finishPhase: (() => void) | undefined;
  if (run && kind === PI_TASK.GENERATION) {
    finishPhase = observeRunControl(runtime, run, runs);
  } else if (kind === PI_TASK.TOOL) {
    finishPhase = instrumentToolPhase(runtime, runs, wrapTool, input?.kind === 'nested');
  }

  // An idle compaction has no input that carries an id, so it joins the last run of its conversation.
  const appConversationId = run
    ? run.appConversationId
    : (getAppConversationId(getTraceCarrier(context)) ?? runs.appConversationIds.get(conversationId));

  const runInScope = async (scope: Scope): Promise<unknown> => {
    // Read at the first phase of a run, which is a `pi.tool` phase when a restarted Harness reruns a
    // tool call, and at each phase outside a run, such as an idle compaction or a task of an extension.
    let sentryConversationId = appConversationId ?? run?.sessionId;
    if (!sentryConversationId) {
      sentryConversationId = await readProviderSessionId(runtime, context);
      if (run && sentryConversationId) {
        run.sessionId = sentryConversationId;
        run.span.setAttribute(GEN_AI_CONVERSATION_ID, sentryConversationId);
      }
    }
    setInferredConversationId(scope, sentryConversationId ?? toSentryConversationId(runs, conversationId));
    setPiAiDriverOptions(scope, options, { operation: 'chat', runtime, context });
    try {
      return await phase();
    } catch (error) {
      // The scheduler faults a task whose phase throws, and a faulted generation ends its run. A
      // throw after an abort mark, or once the Harness closes, is not a fault.
      if (!runtime.signal?.aborted) {
        captureException(error, { mechanism: { handled: false, type: runs.origin } });
        if (run && kind === PI_TASK.GENERATION) {
          endRun(run, runs, { code: SPAN_STATUS_ERROR, message: 'internal_error' });
        }
      }
      throw error;
    } finally {
      finishPhase?.();
    }
  };

  if (!run) {
    return withCleanScopes(getDefaultIsolationScope().clone().setConversationId(appConversationId), () =>
      startNewTrace(() => runInScope(getCurrentScope())),
    );
  }
  return withCleanScopes(run.isolationScope, () => withActiveSpan(callerSpan ?? run.span, runInScope));
}
