import { describe, expect, it } from 'vitest';
import { _shouldDropEvent, dedupeIntegration } from '../../../src/integrations/dedupe';
import type { Event as SentryEvent } from '../../../src/types/event';
import type { Exception } from '../../../src/types/exception';
import type { StackFrame } from '../../../src/types/stackframe';
import type { Stacktrace } from '../../../src/types/stacktrace';

type EventWithException = SentryEvent & {
  exception: {
    values: ExceptionWithStacktrace[];
  };
};
type ExceptionWithStacktrace = Exception & { stacktrace: StacktraceWithFrames };
type StacktraceWithFrames = Stacktrace & { frames: StackFrame[] };

function clone<T>(data: T): T {
  return JSON.parse(JSON.stringify(data));
}

const messageEvent: EventWithException = {
  fingerprint: ['MrSnuffles'],
  message: 'PickleRick',
  exception: {
    values: [
      {
        value: 'PickleRick',
        stacktrace: {
          frames: [
            {
              colno: 1,
              filename: 'filename.js',
              function: 'function',
              lineno: 1,
            },
            {
              colno: 2,
              filename: 'filename.js',
              function: 'function',
              lineno: 2,
            },
          ],
        },
      },
    ],
  },
};
const exceptionEvent: EventWithException = {
  exception: {
    values: [
      {
        stacktrace: {
          frames: [
            {
              colno: 1,
              filename: 'filename.js',
              function: 'function',
              lineno: 1,
            },
            {
              colno: 2,
              filename: 'filename.js',
              function: 'function',
              lineno: 2,
            },
          ],
        },
        type: 'SyntaxError',
        value: 'missing ( on line 10',
      },
    ],
  },
  fingerprint: ['MrSnuffles'],
};

describe('Dedupe', () => {
  describe('shouldDropEvent(messageEvent)', () => {
    it('should not drop if there was no previous event', () => {
      const event = clone(messageEvent);
      expect(_shouldDropEvent(event)).toBe(false);
    });

    it('should not drop if events have different messages', () => {
      const eventA = clone(messageEvent);
      const eventB = clone(messageEvent);
      eventB.message = 'EvilMorty';
      eventB.exception.values[0]!.value = 'EvilMorty';
      expect(_shouldDropEvent(eventA, eventB)).toBe(false);
    });

    it('should not drop if events have same messages, but different stacktraces', () => {
      const eventA = clone(messageEvent);
      const eventB = clone(messageEvent);
      eventB.exception.values[0]!.stacktrace.frames[0]!.colno = 1337;
      expect(_shouldDropEvent(eventA, eventB)).toBe(false);
    });

    it('should drop if there are two events with same messages and no fingerprints', () => {
      const eventA = clone(messageEvent);
      delete eventA.fingerprint;
      const eventB = clone(messageEvent);
      delete eventB.fingerprint;
      expect(_shouldDropEvent(eventA, eventB)).toBe(true);
    });

    it('should drop if there are two events with same messages and same fingerprints', () => {
      const eventA = clone(messageEvent);
      const eventB = clone(messageEvent);
      expect(_shouldDropEvent(eventA, eventB)).toBe(true);
    });

    it('should not drop if there are two events with same message but different fingerprints', () => {
      const eventA = clone(messageEvent);
      const eventB = clone(messageEvent);
      eventA.fingerprint = ['Birdperson'];
      const eventC = clone(messageEvent);
      delete eventC.fingerprint;
      expect(_shouldDropEvent(eventA, eventB)).toBe(false);
      expect(_shouldDropEvent(eventA, eventC)).toBe(false);
      expect(_shouldDropEvent(eventB, eventC)).toBe(false);
    });

    it('should not drop if fingerprints only match when joined', () => {
      const eventA = clone(messageEvent);
      const eventB = clone(messageEvent);
      eventA.fingerprint = ['ab', 'c'];
      eventB.fingerprint = ['a', 'bc'];
      expect(_shouldDropEvent(eventA, eventB)).toBe(false);
    });

    it('should drop if messages are the same but exceptions are different', () => {
      const eventA = clone(messageEvent);
      const eventB = clone(messageEvent);
      eventB.exception.values[0]!.value = 'EvilMorty';
      expect(_shouldDropEvent(eventA, eventB)).toBe(true);
    });
  });

  describe('shouldDropEvent(exceptionEvent)', () => {
    it('should not drop if there was no previous event', () => {
      const event = clone(exceptionEvent);
      expect(_shouldDropEvent(event)).toBe(false);
    });

    it('should drop when events type, value and stacktrace are the same', () => {
      const event = clone(exceptionEvent);
      expect(_shouldDropEvent(event, event)).toBe(true);
    });

    it('should not drop if types are different', () => {
      const eventA = clone(exceptionEvent);
      const eventB = clone(exceptionEvent);
      eventB.exception.values[0]!.type = 'TypeError';
      expect(_shouldDropEvent(eventA, eventB)).toBe(false);
    });

    it('should not drop if values are different', () => {
      const eventA = clone(exceptionEvent);
      const eventB = clone(exceptionEvent);
      eventB.exception.values[0]!.value = 'Expected number, got string';
      expect(_shouldDropEvent(eventA, eventB)).toBe(false);
    });

    it('should not drop if stacktraces are different', () => {
      const eventA = clone(exceptionEvent);
      const eventB = clone(exceptionEvent);
      eventB.exception.values[0]!.stacktrace.frames[0]!.colno = 1337;
      expect(_shouldDropEvent(eventA, eventB)).toBe(false);
    });

    it('should drop if there are two events with same exception and no fingerprints', () => {
      const eventA = clone(exceptionEvent);
      delete eventA.fingerprint;
      const eventB = clone(exceptionEvent);
      delete eventB.fingerprint;
      expect(_shouldDropEvent(eventA, eventB)).toBe(true);
    });

    it('should drop if there are two events with same exception and same fingerprints', () => {
      const eventA = clone(exceptionEvent);
      const eventB = clone(exceptionEvent);
      expect(_shouldDropEvent(eventA, eventB)).toBe(true);
    });

    it('should not drop if there are two events with same exception but different fingerprints', () => {
      const eventA = clone(exceptionEvent);
      const eventB = clone(exceptionEvent);
      eventA.fingerprint = ['Birdperson'];
      const eventC = clone(exceptionEvent);
      delete eventC.fingerprint;
      expect(_shouldDropEvent(eventA, eventB)).toBe(false);
      expect(_shouldDropEvent(eventA, eventC)).toBe(false);
      expect(_shouldDropEvent(eventB, eventC)).toBe(false);
    });

    it('should drop if exceptions are the same but messages are different', () => {
      const eventA = clone(exceptionEvent);
      const eventB = clone(exceptionEvent);
      eventA.message = 'PickleRick';
      eventB.message = 'EvilMorty';
      expect(_shouldDropEvent(eventA, eventB)).toBe(true);
    });

    it('should not drop linked errors that share a cause but differ in the captured error', () => {
      const cause: Exception = {
        type: 'Error',
        value: 'ENOENT: no such file or directory, open missing.json',
      };
      const eventA: SentryEvent = {
        exception: {
          values: [
            cause,
            {
              type: 'Error',
              value: 'Could not load settings',
              stacktrace: {
                frames: [{ filename: 'settings.js', function: 'loadSettings', lineno: 10, colno: 3 }],
              },
            },
          ],
        },
      };
      const eventB: SentryEvent = {
        exception: {
          values: [
            { ...cause },
            {
              type: 'TypeError',
              value: 'Export failed',
              stacktrace: {
                frames: [{ filename: 'export.js', function: 'startExport', lineno: 20, colno: 5 }],
              },
            },
          ],
        },
      };

      expect(_shouldDropEvent(eventA, eventB)).toBe(false);
    });

    it('should drop linked errors when every exception type, value and stacktrace match', () => {
      const event: SentryEvent = {
        exception: {
          values: [
            {
              type: 'Error',
              value: 'ENOENT: no such file or directory, open missing.json',
            },
            {
              type: 'Error',
              value: 'Could not load settings',
              stacktrace: {
                frames: [{ filename: 'settings.js', function: 'loadSettings', lineno: 10, colno: 3 }],
              },
            },
          ],
        },
      };

      expect(_shouldDropEvent(clone(event), clone(event))).toBe(true);
    });

    it('should not drop when a shared cause has no stack and the captured error stacks differ', () => {
      const eventA: SentryEvent = {
        exception: {
          values: [
            { type: 'Error', value: 'ENOENT: no such file or directory, open missing.json' },
            {
              type: 'Error',
              value: 'Could not load settings',
              stacktrace: {
                frames: [{ filename: 'settings.js', function: 'loadSettings', lineno: 10, colno: 3 }],
              },
            },
          ],
        },
      };
      const eventB: SentryEvent = {
        exception: {
          values: [
            { type: 'Error', value: 'ENOENT: no such file or directory, open missing.json' },
            {
              type: 'Error',
              value: 'Could not load settings',
              stacktrace: {
                frames: [{ filename: 'settings.js', function: 'loadSettings', lineno: 11, colno: 3 }],
              },
            },
          ],
        },
      };

      expect(_shouldDropEvent(eventA, eventB)).toBe(false);
    });
  });

  describe('processEvent', () => {
    it('ignores consecutive errors', () => {
      const integration = dedupeIntegration();

      expect(integration.processEvent?.(clone(exceptionEvent), {}, {} as any)).not.toBeNull();
      expect(integration.processEvent?.(clone(exceptionEvent), {}, {} as any)).toBeNull();
      expect(integration.processEvent?.(clone(exceptionEvent), {}, {} as any)).toBeNull();
    });

    it('ignores transactions between errors', () => {
      const integration = dedupeIntegration();

      expect(integration.processEvent?.(clone(exceptionEvent), {}, {} as any)).not.toBeNull();
      expect(
        integration.processEvent?.(
          {
            event_id: 'aa3ff046696b4bc6b609ce6d28fde9e2',
            message: 'someMessage',
            transaction: 'wat',
            type: 'transaction',
          },
          {},
          {} as any,
        ),
      ).not.toBeNull();
      expect(integration.processEvent?.(clone(exceptionEvent), {}, {} as any)).toBeNull();
      expect(integration.processEvent?.(clone(exceptionEvent), {}, {} as any)).toBeNull();
    });

    it('does not drop events it cannot serialize', () => {
      const integration = dedupeIntegration();
      const event = { ...clone(exceptionEvent), fingerprint: [BigInt(1)] as unknown as string[] };

      expect(integration.processEvent?.(event, {}, {} as any)).toBe(event);
      expect(integration.processEvent?.(event, {}, {} as any)).toBe(event);
    });

    it('drops a duplicate when the previous event was mutated in place after dedupe', () => {
      const integration = dedupeIntegration();
      const first = clone(messageEvent);

      expect(integration.processEvent?.(first, {}, {} as any)).toBe(first);

      first.message = 'mutated';
      first.fingerprint!.push('mutated');
      first.exception.values[0]!.value = 'mutated';
      first.exception.values[0]!.stacktrace.frames[0]!.filename = 'app:///mutated.js';

      expect(integration.processEvent?.(clone(messageEvent), {}, {} as any)).toBeNull();
    });
  });
});
