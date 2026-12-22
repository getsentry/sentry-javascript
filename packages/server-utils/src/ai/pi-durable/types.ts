/**
 * Structural subsets of the `@earendil-works/pi-durable` types the instrumentation reads. The SDK
 * does not depend on the package, so only the fields used here are declared, and every one of them
 * is treated as possibly absent at runtime.
 */

export interface PiToolExecutionResult {
  /** The content blocks the tool returns for the model, in pi-durable 1.2.0 and later. */
  output?: unknown[];
  /** The content blocks the tool returns for the model, in pi-durable versions before 1.2.0. */
  content?: unknown[];
  isError?: boolean;
}

export interface PiToolExecutionApi {
  taskId?: unknown;
  conversationId?: unknown;
  callId?: string;
  commit?(change: (tx: object) => unknown, context: unknown): Promise<unknown>;
}

export interface PiTool {
  name: string;
  description?: string;
  execute(args: unknown, api: PiToolExecutionApi, context: unknown): Promise<PiToolExecutionResult>;
}

export interface PiAgent {
  tools?: readonly PiTool[];
  /** The tools that other tools can call with `api.executeTool()`, in pi-durable 1.2.0 and later. */
  callable?: readonly PiTool[];
}

/** The input of a `pi.tool` task. `nested` is a call that a tool made with `api.executeTool()`. */
export interface PiToolTaskInput {
  kind?: string;
  /** The task of the calling tool. */
  parent?: unknown;
  parentCallId?: string;
}

/** The tool result the model receives, as pi-durable commits it in a `pi.tool-result` entry. */
export interface PiToolResultMessage {
  toolCallId?: unknown;
  content?: unknown[];
  isError?: boolean;
}

export interface PiDocToken {
  definition?: { kind?: string };
}

export interface PiEntryToken {
  kind?: string;
}

export interface PiSettlement {
  status?: string;
  reason?: string;
}

/** The `pi.live` document; `run` is present exactly while the conversation is busy. */
export interface PiLiveState {
  run?: { inputs?: unknown[] };
}

/** The `pi.provider` document, in pi-durable 1.0.2 and later. */
export interface PiProviderState {
  sessionId?: string;
}

export type PiCommitChange = (tx: object, current: unknown) => unknown;

/** pi-durable ids (conversations, tasks, submissions) are numbers, typed as `unknown` here. */
export interface PiTaskRuntime {
  readonly taskId: unknown;
  readonly conversationId: unknown;
  readonly signal?: AbortSignal;
  agent(context: unknown): Promise<PiAgent>;
  commit(change: PiCommitChange, context: unknown, ...rest: unknown[]): Promise<void>;
  snapshot?(token: PiDocToken, ownerId: unknown, ...rest: unknown[]): Promise<unknown>;
}

export type PiPhaseHandler = (task: unknown, runtime: PiTaskRuntime, context: unknown) => Promise<unknown>;

export interface PiTaskDefinition {
  name: string;
  phases: Record<string, PiPhaseHandler>;
  abort?: PiPhaseHandler;
}

export interface PiTask {
  definition: PiTaskDefinition;
}

export interface PiRegistrySnapshot {
  task(name: string): PiTask | undefined;
  tasks(): readonly PiTask[];
}

export interface PiRegistryReader {
  snapshot(): PiRegistrySnapshot;
  subscribe(listener: () => void): () => void;
}

/** What a telemetry adapter stores with a submission or a task, in pi-durable 1.4.0 and later. */
export type PiTelemetryCarrier = Record<string, string>;

export interface PiTelemetryPropagation {
  inject(context: PiTelemetryContext): PiTelemetryCarrier | undefined;
  extract(carrier: PiTelemetryCarrier | undefined): PiTelemetryContext;
}

/** The `TelemetryContext` of `@earendil-works/pi-telemetry`. */
export interface PiTelemetryContext {
  readonly propagation?: PiTelemetryPropagation;
  startSpan<T>(options: { name: string }, callback: (span: PiTelemetrySpan) => T | Promise<T>): Promise<T>;
}

export interface PiTelemetrySpan extends PiTelemetryContext {
  addLink(link: unknown): void;
  addEvent(name: string, attributes?: unknown): void;
  setAttributes(attributes: unknown): void;
  setStatus(status: unknown): void;
}

/** The run that a function in {@link PiHarnessSentryOptions} is called for. */
export interface PiRunInfo {
  /** The pi-durable id of the conversation that runs. */
  conversationId: unknown;
  /** Whether a tool call created the conversation. */
  isSubagent: boolean;
}

type PiRunSetting = string | ((run: PiRunInfo) => string | undefined);

/** The `sentry` key that an app can add to the options of `Harness.open()`. */
export interface PiHarnessSentryOptions {
  /** The agent name of the runs. A string does not name the runs of subagents, a function is also called for them. */
  agentName?: PiRunSetting;
  /** The conversation id of the runs, instead of the session id that pi-durable makes. */
  conversationId?: PiRunSetting;
}

export interface PiHarnessOptions {
  sentry?: PiHarnessSentryOptions;
  registry?: PiRegistryReader;
  onReport?: (report: unknown, ...rest: unknown[]) => void;
  /** Read by pi-durable 1.4.0 and later. */
  telemetry?: PiTelemetryContext;
}

export interface PiHarness {
  /** Calls `listener` when `close()` begins. */
  subscribeClose?(listener: () => void): () => void;
}

/** The call that `recordInputs`/`recordOutputs` decide on. */
export type PiDurableCallInfo =
  | {
      /** A model request of a task phase, which pi-ai reports as a `gen_ai.chat` span. */
      operation: 'chat';
      /** The runtime and context pi-durable hands to the phase. */
      runtime: PiTaskRuntime;
      context: unknown;
    }
  | {
      operation: 'execute_tool';
      tool: PiTool;
      /** The arguments of `tool.execute()`. */
      args: unknown;
      api: PiToolExecutionApi;
      context: unknown;
    };
