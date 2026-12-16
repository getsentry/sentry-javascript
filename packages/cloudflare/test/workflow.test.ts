/* eslint-disable @typescript-eslint/unbound-method */
import { getDefaultIsolationScope, getIsolationScope, startSpan, withIsolationScope } from '@sentry/core';
import type { WorkflowEvent, WorkflowStep, WorkflowStepConfig } from 'cloudflare:workers';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { instrumentContext } from '../src/utils/instrumentContext';
import { getInvocationState } from '../src/utils/invocationContext';
import { deterministicTraceIdFromInstanceId, instrumentWorkflowWithSentry } from '../src/workflows';
import { resetSdk } from './testUtils';

vi.mock('../src/instrumentations/worker/instrumentEnv', () => ({
  instrumentEnv: vi.fn((env: unknown) => env),
}));

import { instrumentEnv } from '../src/instrumentations/worker/instrumentEnv';

const NODE_MAJOR_VERSION = parseInt(process.versions.node.split('.')[0]!);

const MOCK_STEP_CTX = { attempt: 1, config: { retries: { limit: 3 }, timeout: 60000 } };

const mockStep: WorkflowStep = {
  do: vi
    .fn()
    .mockImplementation(
      async (
        _name: string,
        configOrCallback: WorkflowStepConfig | ((...args: unknown[]) => Promise<any>),
        maybeCallback?: (...args: unknown[]) => Promise<any>,
      ) => {
        const retryLimit = 3;
        let attempt = 0;

        while (attempt <= retryLimit) {
          attempt += 1;
          const stepCtx = { attempt, config: { retries: { limit: retryLimit }, timeout: 60000 } };

          try {
            if (typeof configOrCallback === 'function') {
              return await configOrCallback(stepCtx);
            } else {
              return await (maybeCallback ? maybeCallback(stepCtx) : Promise.resolve());
            }
          } catch {
            await new Promise(resolve => setTimeout(resolve, 1000));
          }
        }
      },
    ),
  sleep: vi.fn(),
  sleepUntil: vi.fn(),
  waitForEvent: vi.fn(),
};

const mockTransport = {
  send: vi.fn().mockImplementation(() => Promise.resolve({ statusCode: 200 })),
  flush: vi.fn().mockImplementation(() => Promise.resolve(true)),
  close: vi.fn().mockImplementation(() => Promise.resolve(true)),
};

const mockContext: ExecutionContext = {
  waitUntil: vi.fn().mockImplementation(promise => promise),
  passThroughOnException: vi.fn(),
  props: {},
};

function getSentryOptions() {
  return {
    dsn: 'https://8@ingest.sentry.io/4',
    release: '1.0.0',
    tracesSampleRate: 1.0,
    traceLifecycle: 'static' as const,
    transport: () => mockTransport,
  };
}

type Params = {
  //
};

const INSTANCE_ID = 'ae0ee067-61b3-4852-9219-5d62282270f0';
const SAMPLE_RAND = '0.44116884107728693';
const TRACE_ID = INSTANCE_ID.replace(/-/g, '');

async function drainWaitUntilLikeCloudflareVitestPool(
  waitUntilPromises: Promise<unknown>[],
  timeoutMs = 100,
): Promise<void> {
  while (waitUntilPromises.length > 0) {
    const batch = waitUntilPromises.splice(0);
    let timeoutId: ReturnType<typeof setTimeout> | undefined;

    const result = await Promise.race([
      Promise.allSettled(batch).then(() => 'settled' as const),
      new Promise<'timed-out'>(resolve => {
        timeoutId = setTimeout(() => resolve('timed-out'), timeoutMs);
      }),
    ]);

    if (timeoutId) {
      clearTimeout(timeoutId);
    }

    if (result === 'timed-out') {
      throw new Error('Cloudflare Vitest worker pool timed out while draining waitUntil promises');
    }
  }
}

describe.skipIf(NODE_MAJOR_VERSION < 20)('workflows', () => {
  beforeEach(() => {
    resetSdk();
    vi.clearAllMocks();
  });

  test('hashStringToUuid hashes a string to a UUID for Sentry trace ID', async () => {
    const UUID_WITHOUT_HYPHENS_REGEX = /^[0-9a-f]{32}$/i;
    expect(await deterministicTraceIdFromInstanceId('s')).toMatch(UUID_WITHOUT_HYPHENS_REGEX);
    expect(await deterministicTraceIdFromInstanceId('test-string')).toMatch(UUID_WITHOUT_HYPHENS_REGEX);
    expect(await deterministicTraceIdFromInstanceId(INSTANCE_ID)).toMatch(UUID_WITHOUT_HYPHENS_REGEX);
  });

  test('Calls expected functions', async () => {
    class BasicTestWorkflow {
      constructor(_ctx: ExecutionContext, _env: unknown) {}

      async run(_event: Readonly<WorkflowEvent<Params>>, step: WorkflowStep): Promise<void> {
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const files = await step.do('first step', async () => {
          return { files: ['doc_7392_rev3.pdf', 'report_x29_final.pdf'] };
        });
      }
    }

    const TestWorkflowInstrumented = instrumentWorkflowWithSentry(getSentryOptions, BasicTestWorkflow as any);
    const workflow = new TestWorkflowInstrumented(mockContext, {}) as BasicTestWorkflow;
    const event = { payload: {}, timestamp: new Date(), instanceId: INSTANCE_ID };
    await workflow.run(event, mockStep);

    expect(mockStep.do).toHaveBeenCalledTimes(1);
    expect(mockStep.do).toHaveBeenCalledWith('first step', expect.any(Function));
    // One flush after the step.do (past its span end, so the span rides it, no eager
    // registration) and one at the end of the run
    expect(mockContext.waitUntil).toHaveBeenCalledTimes(2);
    expect(mockContext.waitUntil).toHaveBeenCalledWith(expect.any(Promise));
    expect(mockTransport.send).toHaveBeenCalledTimes(1);
    expect(mockTransport.send).toHaveBeenCalledWith([
      expect.objectContaining({
        trace: expect.objectContaining({
          transaction: 'first step',
          trace_id: TRACE_ID,
          sample_rand: SAMPLE_RAND,
        }),
      }),
      [
        [
          {
            type: 'transaction',
          },
          expect.objectContaining({
            event_id: expect.any(String),
            contexts: {
              trace: expect.objectContaining({
                parent_span_id: undefined,
                span_id: expect.any(String),
                trace_id: TRACE_ID,
                data: expect.objectContaining({
                  'sentry.origin': 'auto.faas.cloudflare.workflow',
                  'sentry.op': 'function',
                  'sentry.segment.name.source': 'task',
                  'sentry.sample_rate': 1,
                }),
                op: 'function',
                status: 'ok',
                origin: 'auto.faas.cloudflare.workflow',
              }),
              cloud_resource: { 'cloud.provider': 'cloudflare' },
              runtime: { name: 'cloudflare' },
            },
            type: 'transaction',
            transaction_info: { source: 'task' },
            start_timestamp: expect.any(Number),
            timestamp: expect.any(Number),
          }),
        ],
      ],
    ]);
  });

  test('constructs the workflow with the runtime ctx and sets the instrumented copy as this.ctx', () => {
    let constructorCtx: ExecutionContext | undefined;

    class NativeCtxWorkflow {
      public ctx!: ExecutionContext;

      public constructor(ctx: ExecutionContext) {
        constructorCtx = ctx;
      }

      public async run(): Promise<void> {}
    }

    const TestWorkflowInstrumented = instrumentWorkflowWithSentry(getSentryOptions, NativeCtxWorkflow as any);
    // A handler that the SDK wrapped passes on its copy of the ctx
    const handlerCtx = instrumentContext(mockContext);
    const workflow = new TestWorkflowInstrumented(handlerCtx, {}) as NativeCtxWorkflow;

    // workerd rejects anything but its own ExecutionContext in the WorkflowEntrypoint constructor
    expect(constructorCtx).toBe(mockContext);
    expect(Object.getPrototypeOf(workflow.ctx)).toBe(handlerCtx);
  });

  test('workflow step and final flush waitUntil promises can be drained by the Cloudflare Vitest worker pool', async () => {
    const waitUntilPromises: Promise<unknown>[] = [];
    const context: ExecutionContext = {
      waitUntil: vi.fn((promise: Promise<unknown>) => {
        waitUntilPromises.push(promise);
      }),
      passThroughOnException: vi.fn(),
      props: {},
    };

    class WaitUntilWorkflow {
      public ctx!: ExecutionContext;

      public async run(_event: Readonly<WorkflowEvent<Params>>, step: WorkflowStep): Promise<void> {
        await step.do('waitUntil step', async () => {
          this.ctx.waitUntil(new Promise<void>(resolve => setTimeout(resolve, 0)));
        });
      }
    }

    const TestWorkflowInstrumented = instrumentWorkflowWithSentry(getSentryOptions, WaitUntilWorkflow as any);
    const workflow = new TestWorkflowInstrumented(context, {}) as WaitUntilWorkflow;
    const event = { payload: {}, timestamp: new Date(), instanceId: INSTANCE_ID };

    await workflow.run(event, mockStep);

    await expect(drainWaitUntilLikeCloudflareVitestPool(waitUntilPromises)).resolves.toBeUndefined();
  });

  test('teardown does not deadlock when a workflow instance is reused across runs', async () => {
    const waitUntilPromises: Promise<unknown>[] = [];
    const context: ExecutionContext = {
      waitUntil: vi.fn((promise: Promise<unknown>) => {
        waitUntilPromises.push(promise);
      }),
      passThroughOnException: vi.fn(),
      props: {},
    };

    let runCount = 0;
    let releaseAppWork: () => void = () => undefined;

    class ReusedWorkflow {
      public ctx!: ExecutionContext;

      public async run(_event: Readonly<WorkflowEvent<Params>>, step: WorkflowStep): Promise<void> {
        runCount += 1;
        await step.do('reused step', async () => {
          if (runCount === 2) {
            this.ctx.waitUntil(
              new Promise<void>(resolve => {
                releaseAppWork = resolve;
              }),
            );
          }
        });
      }
    }

    const TestWorkflowInstrumented = instrumentWorkflowWithSentry(getSentryOptions, ReusedWorkflow as any);
    // Cloudflare reuses a Workflow instance across runs, so `this.ctx`
    // is already instrumented by the first run's init()
    const workflow = new TestWorkflowInstrumented(context, {}) as ReusedWorkflow;
    const event = { payload: {}, timestamp: new Date(), instanceId: INSTANCE_ID };

    await workflow.run(event, mockStep);
    await drainWaitUntilLikeCloudflareVitestPool(waitUntilPromises);

    await workflow.run(event, mockStep);

    releaseAppWork();

    // Both the application work and the teardown promise must settle
    await expect(drainWaitUntilLikeCloudflareVitestPool(waitUntilPromises)).resolves.toBeUndefined();
  });

  test('step errors are still captured when a workflow instance is reused across runs', async () => {
    const waitUntilPromises: Promise<unknown>[] = [];
    const context: ExecutionContext = {
      waitUntil: vi.fn((promise: Promise<unknown>) => {
        waitUntilPromises.push(promise);
      }),
      passThroughOnException: vi.fn(),
      props: {},
    };

    let runCount = 0;

    class ReusedErrorWorkflow {
      public constructor(private _ctx: ExecutionContext) {}

      public async run(_event: Readonly<WorkflowEvent<Params>>, step: WorkflowStep): Promise<void> {
        runCount += 1;
        await step.do('flaky step', async () => {
          if (runCount === 2) {
            throw new Error('second run error');
          }
        });
      }
    }

    // Fails the step through every retry without backoff, so the error is
    // captured on the final attempt and surfaces from run()
    const alwaysFailStep: WorkflowStep = {
      do: vi
        .fn()
        .mockImplementation(
          async (
            _name: string,
            configOrCallback: WorkflowStepConfig | ((...args: unknown[]) => Promise<any>),
            maybeCallback?: (...args: unknown[]) => Promise<any>,
          ) => {
            const retryLimit = 2;
            const callback = (typeof configOrCallback === 'function' ? configOrCallback : maybeCallback)!;
            let lastError: unknown;
            for (let attempt = 1; attempt <= retryLimit + 1; attempt++) {
              try {
                return await callback({ attempt, config: { retries: { limit: retryLimit }, timeout: 60000 } });
              } catch (err) {
                lastError = err;
              }
            }
            throw lastError;
          },
        ),
      sleep: vi.fn(),
      sleepUntil: vi.fn(),
      waitForEvent: vi.fn(),
    };

    const TestWorkflowInstrumented = instrumentWorkflowWithSentry(getSentryOptions, ReusedErrorWorkflow as any);
    const workflow = new TestWorkflowInstrumented(context, {}) as ReusedErrorWorkflow;
    const event = { payload: {}, timestamp: new Date(), instanceId: INSTANCE_ID };

    await workflow.run(event, mockStep);
    await drainWaitUntilLikeCloudflareVitestPool(waitUntilPromises);

    await expect(workflow.run(event, alwaysFailStep)).rejects.toThrow('second run error');
    await expect(drainWaitUntilLikeCloudflareVitestPool(waitUntilPromises)).resolves.toBeUndefined();

    const errorEnvelopes = mockTransport.send.mock.calls.filter(call => {
      const items = (call[0] as any)[1] as any[];
      return items.some(i => i[0].type === 'event');
    });
    expect(errorEnvelopes).toHaveLength(1);
    expect(errorEnvelopes[0]![0][1][0][1]).toMatchObject({
      exception: {
        values: [
          expect.objectContaining({
            type: 'Error',
            value: 'second run error',
            mechanism: { type: 'auto.faas.cloudflare.workflow', handled: true },
          }),
        ],
      },
    });
  });

  test('Wraps env with instrumentEnv', async () => {
    class EnvTestWorkflow {
      constructor(_ctx: ExecutionContext, _env: unknown) {}

      async run(_event: Readonly<WorkflowEvent<Params>>, step: WorkflowStep): Promise<void> {
        await step.do('first step', async () => {
          return { ok: true };
        });
      }
    }

    const mockEnv = { SENTRY_DSN: 'https://key@sentry.io/123', MY_SERVICE: {} };
    const TestWorkflowInstrumented = instrumentWorkflowWithSentry(getSentryOptions, EnvTestWorkflow as any);
    new TestWorkflowInstrumented(mockContext, mockEnv as any);

    expect(instrumentEnv).toHaveBeenCalledTimes(1);
    expect(instrumentEnv).toHaveBeenCalledWith(
      mockEnv,
      expect.objectContaining({ dsn: 'https://8@ingest.sentry.io/4' }),
    );
  });

  test('Calls expected functions with non-uuid instance id', async () => {
    class BasicTestWorkflow {
      constructor(_ctx: ExecutionContext, _env: unknown) {}

      async run(_event: Readonly<WorkflowEvent<Params>>, step: WorkflowStep): Promise<void> {
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const files = await step.do('first step', async () => {
          return { files: ['doc_7392_rev3.pdf', 'report_x29_final.pdf'] };
        });
      }
    }

    const TestWorkflowInstrumented = instrumentWorkflowWithSentry(getSentryOptions, BasicTestWorkflow as any);
    const workflow = new TestWorkflowInstrumented(mockContext, {}) as BasicTestWorkflow;
    const event = { payload: {}, timestamp: new Date(), instanceId: 'ae0ee067' };
    await workflow.run(event, mockStep);

    expect(mockStep.do).toHaveBeenCalledTimes(1);
    expect(mockStep.do).toHaveBeenCalledWith('first step', expect.any(Function));
    // One flush after the step.do (past its span end, so the span rides it, no eager
    // registration) and one at the end of the run
    expect(mockContext.waitUntil).toHaveBeenCalledTimes(2);
    expect(mockContext.waitUntil).toHaveBeenCalledWith(expect.any(Promise));
    expect(mockTransport.send).toHaveBeenCalledTimes(1);
    expect(mockTransport.send).toHaveBeenCalledWith([
      expect.objectContaining({
        trace: expect.objectContaining({
          transaction: 'first step',
          trace_id: '0d2b6d1743ce6d53af4f5ee416ad5d1b',
          sample_rand: '0.3636987869077592',
        }),
      }),
      [
        [
          {
            type: 'transaction',
          },
          expect.objectContaining({
            event_id: expect.any(String),
            contexts: {
              trace: expect.objectContaining({
                parent_span_id: undefined,
                span_id: expect.any(String),
                trace_id: '0d2b6d1743ce6d53af4f5ee416ad5d1b',
                data: expect.objectContaining({
                  'sentry.origin': 'auto.faas.cloudflare.workflow',
                  'sentry.op': 'function',
                  'sentry.segment.name.source': 'task',
                  'sentry.sample_rate': 1,
                }),
                op: 'function',
                status: 'ok',
                origin: 'auto.faas.cloudflare.workflow',
              }),
              cloud_resource: { 'cloud.provider': 'cloudflare' },
              runtime: { name: 'cloudflare' },
            },
            type: 'transaction',
            transaction_info: { source: 'task' },
            start_timestamp: expect.any(Number),
            timestamp: expect.any(Number),
          }),
        ],
      ],
    ]);
  });

  class ErrorTestWorkflow {
    count = 0;
    constructor(_ctx: ExecutionContext, _env: unknown) {}

    async run(_event: Readonly<WorkflowEvent<Params>>, step: WorkflowStep): Promise<void> {
      await step.do('sometimes error step', async () => {
        this.count += 1;

        if (this.count <= 1) {
          throw new Error('Test error');
        }

        return { files: ['doc_7392_rev3.pdf', 'report_x29_final.pdf'] };
      });
    }
  }

  test('Does not capture error on non-final retry attempt (step eventually succeeds)', async () => {
    // ErrorTestWorkflow fails on first attempt, succeeds on second
    // With step context (attempt 1, limit 3), first failure is not final, so no error captured
    const TestWorkflowInstrumented = instrumentWorkflowWithSentry(getSentryOptions, ErrorTestWorkflow as any);
    const workflow = new TestWorkflowInstrumented(mockContext, {}) as ErrorTestWorkflow;
    const event = { payload: {}, timestamp: new Date(), instanceId: INSTANCE_ID };
    await workflow.run(event, mockStep);

    expect(mockStep.do).toHaveBeenCalledTimes(1);
    expect(mockStep.do).toHaveBeenCalledWith('sometimes error step', expect.any(Function));
    // One flush per attempt (failed and retried) and one at the end of the run
    expect(mockContext.waitUntil).toHaveBeenCalledTimes(3);
    expect(mockContext.waitUntil).toHaveBeenCalledWith(expect.any(Promise));
    // No error event (not final attempt), only failed transaction + successful retry transaction
    expect(mockTransport.send).toHaveBeenCalledTimes(2);

    // First: the failed transaction (no error event since not final attempt)
    expect(mockTransport.send).toHaveBeenNthCalledWith(1, [
      expect.objectContaining({
        trace: expect.objectContaining({
          transaction: 'sometimes error step',
          trace_id: TRACE_ID,
          sample_rand: SAMPLE_RAND,
        }),
      }),
      [
        [
          {
            type: 'transaction',
          },
          expect.objectContaining({
            event_id: expect.any(String),
            contexts: {
              trace: expect.objectContaining({
                parent_span_id: undefined,
                span_id: expect.any(String),
                trace_id: TRACE_ID,
                data: expect.objectContaining({
                  'sentry.origin': 'auto.faas.cloudflare.workflow',
                  'sentry.op': 'function',
                  'sentry.segment.name.source': 'task',
                  'sentry.sample_rate': 1,
                }),
                op: 'function',
                status: 'internal_error',
                origin: 'auto.faas.cloudflare.workflow',
              }),
              cloud_resource: { 'cloud.provider': 'cloudflare' },
              runtime: { name: 'cloudflare' },
            },
            type: 'transaction',
            transaction_info: { source: 'task' },
            start_timestamp: expect.any(Number),
            timestamp: expect.any(Number),
          }),
        ],
      ],
    ]);

    // Second: the successful transaction
    expect(mockTransport.send).toHaveBeenNthCalledWith(2, [
      expect.objectContaining({
        trace: expect.objectContaining({
          transaction: 'sometimes error step',
          trace_id: TRACE_ID,
          sample_rand: SAMPLE_RAND,
        }),
      }),
      [
        [
          {
            type: 'transaction',
          },
          expect.objectContaining({
            event_id: expect.any(String),
            contexts: {
              trace: expect.objectContaining({
                parent_span_id: undefined,
                span_id: expect.any(String),
                trace_id: TRACE_ID,
                data: expect.objectContaining({
                  'sentry.origin': 'auto.faas.cloudflare.workflow',
                  'sentry.op': 'function',
                  'sentry.segment.name.source': 'task',
                  'sentry.sample_rate': 1,
                }),
                op: 'function',
                status: 'ok',
                origin: 'auto.faas.cloudflare.workflow',
              }),
              cloud_resource: { 'cloud.provider': 'cloudflare' },
              runtime: { name: 'cloudflare' },
            },
            type: 'transaction',
            transaction_info: { source: 'task' },
            start_timestamp: expect.any(Number),
            timestamp: expect.any(Number),
          }),
        ],
      ],
    ]);
  });

  test('emits a single error event on final retry attempt (with step context)', async () => {
    const retryLimit = 2;
    // Mock that always throws — simulates a step that fails through every retry
    // Passes step context with incrementing attempt and config.retries.limit
    const alwaysFailStep: WorkflowStep = {
      do: vi
        .fn()
        .mockImplementation(
          async (
            _name: string,
            configOrCallback: WorkflowStepConfig | ((...args: unknown[]) => Promise<any>),
            maybeCallback?: (...args: unknown[]) => Promise<any>,
          ) => {
            const callback = (typeof configOrCallback === 'function' ? configOrCallback : maybeCallback)!;
            // Simulate attempts: 1 (initial) + 2 retries = 3 total, then surface the final error
            let lastError: unknown;
            for (let attempt = 1; attempt <= retryLimit + 1; attempt++) {
              try {
                return await callback({ attempt, config: { retries: { limit: retryLimit }, timeout: 60000 } });
              } catch (err) {
                lastError = err;
              }
            }
            throw lastError;
          },
        ),
      sleep: vi.fn(),
      sleepUntil: vi.fn(),
      waitForEvent: vi.fn(),
    };

    class AlwaysFailWorkflow {
      constructor(_ctx: ExecutionContext, _env: unknown) {}

      async run(_event: Readonly<WorkflowEvent<Params>>, step: WorkflowStep): Promise<void> {
        await step.do('always failing step', async () => {
          throw new Error('boom');
        });
      }
    }

    const TestWorkflowInstrumented = instrumentWorkflowWithSentry(() => getSentryOptions(), AlwaysFailWorkflow as any);
    const workflow = new TestWorkflowInstrumented(mockContext, {}) as AlwaysFailWorkflow;
    const event = { payload: {}, timestamp: new Date(), instanceId: INSTANCE_ID };
    await expect(workflow.run(event, alwaysFailStep)).rejects.toThrow('boom');

    // Exactly one error event on the final attempt (attempt 3 > limit 2)
    const errorEnvelopes = mockTransport.send.mock.calls.filter(call => {
      const items = (call[0] as any)[1] as any[];
      return items.some(i => i[0].type === 'event');
    });
    expect(errorEnvelopes).toHaveLength(1);
    expect(errorEnvelopes[0]![0][1][0][1]).toMatchObject({
      exception: {
        values: [
          expect.objectContaining({
            type: 'Error',
            value: 'boom',
            mechanism: { type: 'auto.faas.cloudflare.workflow', handled: true },
          }),
        ],
      },
    });
  });

  describe('NonRetryableError before the final attempt', () => {
    class NonRetryableError extends Error {
      constructor(message: string, name = 'NonRetryableError') {
        super(message);
        this.name = name;
      }
    }

    async function runFailingWorkflow(createError: () => Error): Promise<{ errorEvents: any[]; attempts: number }> {
      const retryLimit = 2;
      let attempts = 0;
      const step: WorkflowStep = {
        do: vi
          .fn()
          .mockImplementation(
            async (
              _name: string,
              configOrCallback: WorkflowStepConfig | ((...args: unknown[]) => Promise<any>),
              maybeCallback?: (...args: unknown[]) => Promise<any>,
            ) => {
              const callback = (typeof configOrCallback === 'function' ? configOrCallback : maybeCallback)!;
              let lastError: unknown;
              for (let attempt = 1; attempt <= retryLimit + 1; attempt++) {
                attempts = attempt;
                try {
                  return await callback({ attempt, config: { retries: { limit: retryLimit }, timeout: 60000 } });
                } catch (err) {
                  lastError = err;
                  // The engine's rule for ending a step without further retries
                  const { name, message } = err as Error;
                  if (name === 'NonRetryableError' || message.startsWith('NonRetryableError')) {
                    break;
                  }
                }
              }
              throw lastError;
            },
          ),
        sleep: vi.fn(),
        sleepUntil: vi.fn(),
        waitForEvent: vi.fn(),
      };

      class FailingWorkflow {
        constructor(_ctx: ExecutionContext, _env: unknown) {}

        async run(_event: Readonly<WorkflowEvent<Params>>, step: WorkflowStep): Promise<void> {
          await step.do('failing step', async () => {
            throw createError();
          });
        }
      }

      const TestWorkflowInstrumented = instrumentWorkflowWithSentry(() => getSentryOptions(), FailingWorkflow as any);
      const workflow = new TestWorkflowInstrumented(mockContext, {}) as FailingWorkflow;
      const event = { payload: {}, timestamp: new Date(), instanceId: INSTANCE_ID };
      await expect(workflow.run(event, step)).rejects.toThrow('permanent failure');

      const errorEvents = mockTransport.send.mock.calls
        .map(call => (call[0] as any)[1] as any[])
        .flatMap(items => items.filter(i => i[0].type === 'event').map(i => i[1]));

      return { errorEvents, attempts };
    }

    test('captures a NonRetryableError thrown on the first attempt', async () => {
      const { errorEvents, attempts } = await runFailingWorkflow(() => new NonRetryableError('permanent failure'));

      expect(attempts).toBe(1);
      expect(errorEvents).toHaveLength(1);
      expect(errorEvents[0]).toMatchObject({
        exception: {
          values: [
            expect.objectContaining({
              type: 'NonRetryableError',
              value: 'permanent failure',
              mechanism: { type: 'auto.faas.cloudflare.workflow', handled: true },
            }),
          ],
        },
      });
    });

    test('captures an error whose message starts with "NonRetryableError" on the first attempt', async () => {
      const { errorEvents, attempts } = await runFailingWorkflow(
        () => new Error('NonRetryableError: permanent failure'),
      );

      expect(attempts).toBe(1);
      expect(errorEvents).toHaveLength(1);
    });

    test('captures a NonRetryableError with a custom name only on the final attempt, as the engine retries it', async () => {
      const { errorEvents, attempts } = await runFailingWorkflow(
        () => new NonRetryableError('permanent failure', 'MyError'),
      );

      expect(attempts).toBe(3);
      expect(errorEvents).toHaveLength(1);
      expect(errorEvents[0]).toMatchObject({
        exception: { values: [expect.objectContaining({ type: 'MyError', value: 'permanent failure' })] },
      });
    });
  });

  describe('errors that fail run()', () => {
    const event = { payload: {}, timestamp: new Date(), instanceId: INSTANCE_ID };

    test('captures an error thrown in run() outside a step', async () => {
      class ThrowingWorkflow {
        constructor(_ctx: ExecutionContext, _env: unknown) {}

        async run(_event: Readonly<WorkflowEvent<Params>>, _step: WorkflowStep): Promise<void> {
          throw new TypeError('thrown before any step');
        }
      }

      const TestWorkflowInstrumented = instrumentWorkflowWithSentry(() => getSentryOptions(), ThrowingWorkflow as any);
      const workflow = new TestWorkflowInstrumented(mockContext, {}) as ThrowingWorkflow;
      await expect(workflow.run(event, mockStep)).rejects.toThrow('thrown before any step');

      const errorEvents = mockTransport.send.mock.calls
        .map(call => (call[0] as any)[1] as any[])
        .flatMap(items => items.filter(i => i[0].type === 'event').map(i => i[1]));

      expect(errorEvents).toHaveLength(1);
      expect(errorEvents[0]).toMatchObject({
        exception: {
          values: [
            expect.objectContaining({
              type: 'TypeError',
              value: 'thrown before any step',
              mechanism: { type: 'auto.faas.cloudflare.workflow', handled: false },
            }),
          ],
        },
      });
    });

    test('captures a step rejection that does not come from the step callback', async () => {
      const timedOutStep: WorkflowStep = {
        ...mockStep,
        do: vi.fn().mockRejectedValue(new Error('Execution timed out after 1000ms')),
      };

      class TimedOutWorkflow {
        constructor(_ctx: ExecutionContext, _env: unknown) {}

        async run(_event: Readonly<WorkflowEvent<Params>>, step: WorkflowStep): Promise<void> {
          await step.do('slow step', async () => 'never called');
        }
      }

      const TestWorkflowInstrumented = instrumentWorkflowWithSentry(() => getSentryOptions(), TimedOutWorkflow as any);
      const workflow = new TestWorkflowInstrumented(mockContext, {}) as TimedOutWorkflow;
      await expect(workflow.run(event, timedOutStep)).rejects.toThrow('Execution timed out after 1000ms');

      const errorEvents = mockTransport.send.mock.calls
        .map(call => (call[0] as any)[1] as any[])
        .flatMap(items => items.filter(i => i[0].type === 'event').map(i => i[1]));

      expect(errorEvents).toHaveLength(1);
      expect(errorEvents[0]).toMatchObject({
        exception: {
          values: [
            expect.objectContaining({
              value: 'Execution timed out after 1000ms',
              mechanism: { type: 'auto.faas.cloudflare.workflow', handled: false },
            }),
          ],
        },
      });
    });

    test('captures a step callback error only once when the engine rejects with a copy of it', async () => {
      const copyingStep: WorkflowStep = {
        ...mockStep,
        do: vi.fn().mockImplementation(async (_name: string, callback: (...args: unknown[]) => Promise<any>) => {
          try {
            return await callback({ attempt: 1, config: { retries: { limit: 0 }, timeout: 60000 } });
          } catch (err) {
            throw new Error((err as Error).message);
          }
        }),
      };

      class FailingStepWorkflow {
        constructor(_ctx: ExecutionContext, _env: unknown) {}

        async run(_event: Readonly<WorkflowEvent<Params>>, step: WorkflowStep): Promise<void> {
          await step.do('failing step', async () => {
            throw new Error('thrown inside the step callback');
          });
        }
      }

      const TestWorkflowInstrumented = instrumentWorkflowWithSentry(
        () => getSentryOptions(),
        FailingStepWorkflow as any,
      );
      const workflow = new TestWorkflowInstrumented(mockContext, {}) as FailingStepWorkflow;
      await expect(workflow.run(event, copyingStep)).rejects.toThrow('thrown inside the step callback');

      const errorEvents = mockTransport.send.mock.calls
        .map(call => (call[0] as any)[1] as any[])
        .flatMap(items => items.filter(i => i[0].type === 'event').map(i => i[1]));

      expect(errorEvents).toHaveLength(1);
      expect(errorEvents[0]).toMatchObject({
        exception: {
          values: [
            expect.objectContaining({
              value: 'thrown inside the step callback',
              mechanism: { type: 'auto.faas.cloudflare.workflow', handled: true },
            }),
          ],
        },
      });
    });

    test('captures the last rejection when earlier attempts failed in the callback without a capture', async () => {
      const timeoutAfterRetryStep: WorkflowStep = {
        ...mockStep,
        do: vi.fn().mockImplementation(async (_name: string, callback: (...args: unknown[]) => Promise<any>) => {
          await callback({ attempt: 1, config: { retries: { limit: 1 }, timeout: 60000 } }).catch(() => undefined);
          throw new Error('Execution timed out after 1000ms');
        }),
      };

      class RetriedWorkflow {
        constructor(_ctx: ExecutionContext, _env: unknown) {}

        async run(_event: Readonly<WorkflowEvent<Params>>, step: WorkflowStep): Promise<void> {
          await step.do('retried step', async () => {
            throw new Error('first attempt failed');
          });
        }
      }

      const TestWorkflowInstrumented = instrumentWorkflowWithSentry(() => getSentryOptions(), RetriedWorkflow as any);
      const workflow = new TestWorkflowInstrumented(mockContext, {}) as RetriedWorkflow;
      await expect(workflow.run(event, timeoutAfterRetryStep)).rejects.toThrow('Execution timed out after 1000ms');

      const errorEvents = mockTransport.send.mock.calls
        .map(call => (call[0] as any)[1] as any[])
        .flatMap(items => items.filter(i => i[0].type === 'event').map(i => i[1]));

      expect(errorEvents).toHaveLength(1);
      expect(errorEvents[0]).toMatchObject({
        exception: { values: [expect.objectContaining({ value: 'Execution timed out after 1000ms' })] },
      });
    });
  });

  test('emits error per attempt on older Cloudflare without step context', async () => {
    // Mock that always throws — simulates a step that fails through every retry
    // Does NOT pass step context (simulates older Cloudflare versions)
    const alwaysFailStepNoContext: WorkflowStep = {
      do: vi
        .fn()
        .mockImplementation(
          async (
            _name: string,
            configOrCallback: WorkflowStepConfig | ((...args: unknown[]) => Promise<any>),
            maybeCallback?: (...args: unknown[]) => Promise<any>,
          ) => {
            const callback = (typeof configOrCallback === 'function' ? configOrCallback : maybeCallback)!;
            // Simulate 3 retry attempts that all fail, no step context passed
            let lastError: unknown;
            for (let i = 0; i < 3; i++) {
              try {
                return await callback();
              } catch (err) {
                lastError = err;
              }
            }
            throw lastError;
          },
        ),
      sleep: vi.fn(),
      sleepUntil: vi.fn(),
      waitForEvent: vi.fn(),
    };

    class AlwaysFailWorkflow {
      constructor(_ctx: ExecutionContext, _env: unknown) {}

      async run(_event: Readonly<WorkflowEvent<Params>>, step: WorkflowStep): Promise<void> {
        await step.do('always failing step', async () => {
          throw new Error('boom');
        });
      }
    }

    const TestWorkflowInstrumented = instrumentWorkflowWithSentry(() => getSentryOptions(), AlwaysFailWorkflow as any);
    const workflow = new TestWorkflowInstrumented(mockContext, {}) as AlwaysFailWorkflow;
    const event = { payload: {}, timestamp: new Date(), instanceId: INSTANCE_ID };
    await expect(workflow.run(event, alwaysFailStepNoContext)).rejects.toThrow('boom');

    // 3 error events, one per attempt (legacy behavior without step context)
    const errorEnvelopes = mockTransport.send.mock.calls.filter(call => {
      const items = (call[0] as any)[1] as any[];
      return items.some(i => i[0].type === 'event');
    });
    expect(errorEnvelopes).toHaveLength(3);
  });

  test('Sampled random via instanceId (no events when sampled out and no final error)', async () => {
    // ErrorTestWorkflow fails once then succeeds. With step context, non-final errors
    // are not captured. With low tracesSampleRate, transactions are also not sent.
    const TestWorkflowInstrumented = instrumentWorkflowWithSentry(
      // Override the tracesSampleRate to 0.4 to be below the sampleRand
      // calculated from the instanceId
      () => ({ ...getSentryOptions(), tracesSampleRate: 0.4 }),
      ErrorTestWorkflow as any,
    );
    const workflow = new TestWorkflowInstrumented(mockContext, {}) as ErrorTestWorkflow;
    const event = { payload: {}, timestamp: new Date(), instanceId: INSTANCE_ID };
    await workflow.run(event, mockStep);

    expect(mockStep.do).toHaveBeenCalledTimes(1);
    expect(mockStep.do).toHaveBeenCalledWith('sometimes error step', expect.any(Function));
    expect(mockContext.waitUntil).toHaveBeenCalledTimes(3);
    expect(mockContext.waitUntil).toHaveBeenCalledWith(expect.any(Promise));

    // No error events (not final attempt) and no transactions (sampled out)
    expect(mockTransport.send).toHaveBeenCalledTimes(0);
  });

  test('Forwards step context (ctx) to user callback', async () => {
    const callbackSpy = vi.fn().mockResolvedValue({ ok: true });

    class CtxTestWorkflow {
      constructor(_ctx: ExecutionContext, _env: unknown) {}

      async run(_event: Readonly<WorkflowEvent<Params>>, step: WorkflowStep): Promise<void> {
        await step.do('ctx step', callbackSpy);
      }
    }

    const TestWorkflowInstrumented = instrumentWorkflowWithSentry(getSentryOptions, CtxTestWorkflow as any);
    const workflow = new TestWorkflowInstrumented(mockContext, {}) as CtxTestWorkflow;
    const event = { payload: {}, timestamp: new Date(), instanceId: INSTANCE_ID };
    await workflow.run(event, mockStep);

    expect(callbackSpy).toHaveBeenCalledTimes(1);
    expect(callbackSpy).toHaveBeenCalledWith(MOCK_STEP_CTX);
  });

  test('Step.do span becomes child of surrounding custom span', async () => {
    class ParentChildWorkflow {
      constructor(_ctx: ExecutionContext, _env: unknown) {}

      async run(_event: Readonly<WorkflowEvent<Params>>, step: WorkflowStep): Promise<void> {
        await startSpan({ name: 'custom span' }, async () => {
          await step.do('first step', async () => {
            return { files: ['a'] };
          });
        });
      }
    }

    const TestWorkflowInstrumented = instrumentWorkflowWithSentry(getSentryOptions, ParentChildWorkflow as any);
    const workflow = new TestWorkflowInstrumented(mockContext, {}) as ParentChildWorkflow;
    const event = { payload: {}, timestamp: new Date(), instanceId: INSTANCE_ID };
    await workflow.run(event, mockStep);

    // One flush after step.do (past its span end) and one at end of run
    expect(mockContext.waitUntil).toHaveBeenCalledTimes(2);
    expect(mockTransport.send).toHaveBeenCalledTimes(1);

    const sendArg = mockTransport.send.mock.calls[0]![0];
    const items = sendArg[1] as any[];
    const rootSpanItem = items.find(i => i[0].type === 'transaction');
    expect(rootSpanItem).toBeDefined();
    const rootSpan = rootSpanItem[1];

    expect(rootSpan.transaction).toBe('custom span');
    const rootSpanId = rootSpan.contexts.trace.span_id;

    // Child span for the step.do with the custom span as parent
    const stepSpan = rootSpan.spans.find((s: any) => s.description === 'first step' && s.op === 'function');
    expect(stepSpan).toBeDefined();
    expect(stepSpan.parent_span_id).toBe(rootSpanId);
  });

  test('step callbacks run on the run isolation scope even when the engine invokes them outside it', async () => {
    // The Workflows engine calls step callbacks from its own async context, not from the one
    // `run` is executing in. Emulate that by invoking the callback under the default isolation
    // scope: without the restore, the step would see neither the run's scope data nor its
    // invocation state (and eager sends would have no `waitUntil` to attach to).
    const foreignStep: WorkflowStep = {
      ...mockStep,
      do: vi
        .fn()
        .mockImplementation(async (_name: string, callback: (...args: unknown[]) => Promise<unknown>) =>
          withIsolationScope(getDefaultIsolationScope(), () => callback(MOCK_STEP_CTX)),
        ),
    };
    let tagInsideStep: unknown;
    let hasInvocationStateInsideStep = false;

    class ScopeWorkflow {
      constructor(_ctx: ExecutionContext, _env: unknown) {}

      async run(_event: Readonly<WorkflowEvent<Params>>, step: WorkflowStep): Promise<void> {
        getIsolationScope().setTag('wf.run', 'marker');
        await step.do('scoped step', async () => {
          tagInsideStep = getIsolationScope().getScopeData().tags['wf.run'];
          hasInvocationStateInsideStep = getInvocationState() !== undefined;
        });
      }
    }

    const TestWorkflowInstrumented = instrumentWorkflowWithSentry(getSentryOptions, ScopeWorkflow as any);
    const workflow = new TestWorkflowInstrumented(mockContext, {}) as ScopeWorkflow;
    await workflow.run({ payload: {}, timestamp: new Date(), instanceId: INSTANCE_ID }, foreignStep);

    expect(tagInsideStep).toBe('marker');
    expect(hasInvocationStateInsideStep).toBe(true);
  });
});
