import { join } from 'node:path';
import type { Event } from '@sentry/core';
import { afterAll, describe, expect, test } from 'vitest';
import { supports } from '../../utils/index';
import { cleanupChildProcesses, createRunner } from '../../utils/runner';

function EXCEPTION(thread_id = '0', fn = 'longWork') {
  return {
    values: [
      {
        type: 'EventLoopBlocked',
        value: 'Event Loop Blocked for at least 1000 ms',
        mechanism: { type: 'ANR' },
        thread_id,
        stacktrace: {
          frames: expect.arrayContaining([
            expect.objectContaining({
              colno: expect.any(Number),
              lineno: expect.any(Number),
              filename: expect.any(String),
              function: '?',
              in_app: true,
            }),
            expect.objectContaining({
              colno: expect.any(Number),
              lineno: expect.any(Number),
              filename: expect.any(String),
              function: fn,
              in_app: true,
            }),
          ]),
        },
      },
    ],
  };
}

const ANR_EVENT = (trace: boolean = false) => ({
  // Ensure we have context
  contexts: {
    ...(trace
      ? {
          trace: {
            span_id: expect.stringMatching(/[a-f\d]{16}/),
            trace_id: expect.stringMatching(/[a-f\d]{32}/),
          },
        }
      : {}),
    device: {
      arch: expect.any(String),
    },
    app: {
      app_start_time: expect.any(String),
    },
    os: {
      name: expect.any(String),
    },
    culture: {
      timezone: expect.any(String),
    },
  },
  threads: {
    values: [
      {
        id: '0',
        name: 'main',
        crashed: true,
        current: true,
        main: true,
      },
    ],
  },
  // and an exception that is our ANR
  exception: EXCEPTION(),
});

function ANR_EVENT_WITH_DEBUG_META(file: string): Event {
  return {
    ...ANR_EVENT(),
    debug_meta: {
      images: [
        {
          type: 'sourcemap',
          debug_id: 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaa',
          code_file: expect.stringContaining(file),
        },
      ],
    },
  };
}

describe('Thread Blocked Native', { timeout: 30_000 }, () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  test('CJS', async () => {
    await createRunner(__dirname, 'basic.js')
      .withMockSentryServer()
      .expect({ event: ANR_EVENT_WITH_DEBUG_META('basic') })
      .start()
      .completed();
  });

  test('ESM', async () => {
    await createRunner(__dirname, 'basic.mjs')
      .withMockSentryServer()
      .expect({
        event: {
          ...ANR_EVENT_WITH_DEBUG_META('basic'),
          // Ensures breadcrumbs make it through the poll state rather than via AsyncLocalStorage
          breadcrumbs: [
            {
              timestamp: expect.any(Number),
              category: 'test',
              message: 'blocking event loop soon',
              level: 'info',
            },
          ],
        },
      })
      .start()
      .completed();
  });

  test('ESM frame filenames match the debug image code_file', async () => {
    await createRunner(__dirname, 'basic.mjs')
      .withMockSentryServer()
      .expect({
        event: event => {
          const filenames = event.exception?.values?.[0]?.stacktrace?.frames?.map(frame => frame.filename);
          const codeFile = join(__dirname, 'basic.mjs');

          expect(event.debug_meta?.images).toEqual([expect.objectContaining({ code_file: codeFile })]);
          expect(filenames).toContain(codeFile);
          expect(filenames).not.toContainEqual(expect.stringMatching(/^file:/));
        },
      })
      .start()
      .completed();
  });

  test('Custom appRootPath', async () => {
    const ANR_EVENT_WITH_SPECIFIC_DEBUG_META: Event = {
      ...ANR_EVENT(),
      debug_meta: {
        images: [
          {
            type: 'sourcemap',
            debug_id: 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaa',
            code_file: 'app:///app-path.mjs',
          },
        ],
      },
    };

    await createRunner(__dirname, 'app-path.mjs')
      .withMockSentryServer()
      .expect({ event: ANR_EVENT_WITH_SPECIFIC_DEBUG_META })
      .start()
      .completed();
  });

  test('multiple events via maxEventsPerHour', async () => {
    await createRunner(__dirname, 'basic-multiple.mjs')
      .withMockSentryServer()
      .expect({ event: ANR_EVENT_WITH_DEBUG_META('basic-multiple') })
      .expect({ event: ANR_EVENT_WITH_DEBUG_META('basic-multiple') })
      .start()
      .completed();
  });

  test('blocked indefinitely', async () => {
    await createRunner(__dirname, 'indefinite.mjs')
      .withMockSentryServer()
      .expect({ event: ANR_EVENT() })
      .start()
      .completed();
  });

  test('should exit', async () => {
    await createRunner(__dirname, 'should-exit.js').start().exited();
  });

  test('should exit forced', async () => {
    await createRunner(__dirname, 'should-exit-forced.js').start().exited();
  });

  test('can be disabled with disableBlockDetectionForCallback', async () => {
    await createRunner(__dirname, 'basic-disabled.mjs')
      .withMockSentryServer()
      .expect({
        event: {
          ...ANR_EVENT(),
          exception: EXCEPTION('0', 'longWorkOther'),
        },
      })
      .start()
      .completed();
  });

  test('worker thread', { timeout: 60_000 }, async () => {
    const instrument = join(__dirname, 'instrument.mjs');
    await createRunner(__dirname, 'worker-main.mjs')
      .withMockSentryServer()
      .withFlags('--import', instrument)
      .expect({
        event: event => {
          const crashedThread = event.threads?.values?.find(thread => thread.crashed)?.id as string | undefined;
          expect(crashedThread).toBeDefined();

          const expectedEvent = ANR_EVENT();
          expect(event).toMatchObject({
            ...expectedEvent,
            // We compare this separately below
            threads: expect.any(Object),
            exception: {
              ...EXCEPTION(crashedThread),
            },
          });

          const threadValues = event.threads?.values ?? [];
          expect(threadValues).toHaveLength(2);
          // Any order is fine, we just check that both are present
          expect(threadValues).toContainEqual(
            expect.objectContaining({
              id: '0',
              name: 'main',
              crashed: false,
              current: true,
              main: true,
              stacktrace: {
                frames: expect.any(Array),
              },
            }),
          );
          expect(threadValues).toContainEqual(
            expect.objectContaining({
              id: crashedThread,
              name: `worker-${crashedThread}`,
              crashed: true,
              current: true,
              main: false,
            }),
          );
        },
      })
      .start()
      .completed();
  });

  test.runIf(supports({ min: 24 }))('Capture scope via AsyncLocalStorage', async () => {
    const instrument = join(__dirname, 'instrument.mjs');
    await createRunner(__dirname, 'isolated.mjs')
      .withMockSentryServer()
      .withInstrument(instrument)
      .expect({
        event: event => {
          const crashedThread = event.threads?.values?.find(thread => thread.crashed)?.id as string;
          expect(crashedThread).toBeDefined();

          expect(event).toMatchObject({
            ...ANR_EVENT(true),
            exception: {
              ...EXCEPTION(crashedThread),
            },
            breadcrumbs: [
              {
                timestamp: expect.any(Number),
                category: 'console',
                data: { arguments: ['Starting task 5'], logger: 'console' },
                level: 'log',
                message: 'Starting task 5',
              },
            ],
            user: { id: 5, email: 'something@gmail.com' },
            threads: {
              values: [
                {
                  id: '0',
                  name: 'main',
                  crashed: true,
                  current: true,
                  main: true,
                },
              ],
            },
          });
        },
      })
      .start()
      .completed();
  });
});
