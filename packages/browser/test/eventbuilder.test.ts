/**
 * @vitest-environment jsdom
 */

import { runInNewContext } from 'node:vm';
import { addNonEnumerableProperty } from '@sentry/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultStackParser } from '../src';
import { eventFromMessage, eventFromUnknownInput, extractMessage, extractType } from '../src/eventbuilder';

vi.mock('@sentry/core', async requireActual => {
  return {
    ...((await requireActual()) as any),
    getClient() {
      return {
        getOptions(): any {
          return { normalizeDepth: 6 };
        },
      };
    },
  };
});

class MyTestClass {
  prop1 = 'hello';
  prop2 = 2;
}

afterEach(() => {
  vi.resetAllMocks();
});

describe('eventFromUnknownInput', () => {
  it('should use normalizeDepth from init options', () => {
    const deepObject = {
      a: {
        b: {
          c: {
            d: {
              e: {
                f: {
                  g: 'foo',
                },
              },
            },
          },
        },
      },
    };

    const event = eventFromUnknownInput(defaultStackParser, deepObject);

    expect(event.extra?.__serialized__).toEqual({
      a: {
        b: {
          c: {
            d: {
              e: {
                f: '[Object]',
              },
            },
          },
        },
      },
    });
  });

  it.each([
    ['empty object', {}, {}, 'Object captured as exception with keys: [object has no keys]'],
    [
      'pojo',
      { prop1: 'hello', prop2: 2 },
      { prop1: 'hello', prop2: 2 },
      'Object captured as exception with keys: prop1, prop2',
    ],
    [
      'Custom Class',
      new MyTestClass(),
      { prop1: 'hello', prop2: 2 },
      'Object captured as exception with keys: prop1, prop2',
    ],
    [
      'Event',
      new Event('custom'),
      {
        currentTarget: null,
        isTrusted: false,
        target: null,
        type: 'custom',
      },
      'Event `Event` (type=custom) captured as exception',
    ],
    [
      'MouseEvent',
      new MouseEvent('click'),
      {
        currentTarget: null,
        isTrusted: false,
        target: null,
        type: 'click',
      },
      'Event `MouseEvent` (type=click) captured as exception',
    ],
  ] as [string, Record<string, unknown>, Record<string, unknown>, string][])(
    'has correct exception value for %s',
    (_name, exception, serializedException, expected) => {
      const actual = eventFromUnknownInput(defaultStackParser, exception);
      expect(actual.exception?.values?.[0]?.value).toEqual(expected);

      expect(actual.extra).toEqual({
        __serialized__: serializedException,
      });
    },
  );

  it('handles object with error prop', () => {
    const error = new Error('Some error');
    const event = eventFromUnknownInput(defaultStackParser, {
      foo: { bar: 'baz' },
      name: 'BadType',
      err: error,
    });

    expect(event.exception?.values?.[0]).toEqual(
      expect.objectContaining({
        mechanism: { handled: true, synthetic: true, type: 'generic' },
        type: 'Error',
        value: 'Some error',
      }),
    );
    expect(event.extra).toEqual({
      __serialized__: {
        foo: { bar: 'baz' },
        name: 'BadType',
        err: {
          message: 'Some error',
          name: 'Error',
          stack: expect.stringContaining('Error: Some error'),
        },
      },
    });
  });

  it('handles object with error prop created in another realm', () => {
    const error = runInNewContext(`new Error('Some error')`) as Error;
    expect(error).not.toBeInstanceOf(Error);

    const event = eventFromUnknownInput(defaultStackParser, {
      err: error,
    });

    expect(event.exception?.values?.[0]).toEqual(
      expect.objectContaining({
        type: 'Error',
        value: 'Some error',
      }),
    );
  });

  it('handles class with error prop', () => {
    const error = new Error('Some error');

    class MyTestClass {
      prop1 = 'hello';
      prop2 = error;
    }

    const event = eventFromUnknownInput(defaultStackParser, new MyTestClass());

    expect(event.exception?.values?.[0]).toEqual(
      expect.objectContaining({
        mechanism: { handled: true, synthetic: true, type: 'generic' },
        type: 'Error',
        value: 'Some error',
      }),
    );
    expect(event.extra).toEqual({
      __serialized__: {
        prop1: 'hello',
        prop2: {
          message: 'Some error',
          name: 'Error',
          stack: expect.stringContaining('Error: Some error'),
        },
      },
    });
  });

  it('uses the stringified value for a non-Error input when attachStacktrace is true', async () => {
    const syntheticException = new Error('Test message');
    const event = await eventFromUnknownInput(defaultStackParser, new Response('test body'), syntheticException, true);

    expect(event.exception?.values?.[0]).toEqual(
      expect.objectContaining({
        mechanism: { handled: true, synthetic: true, type: 'generic' },
        type: 'Error',
        value: '[object Response]',
      }),
    );
  });

  it('does not throw and stringifies the value for a Symbol input', async () => {
    const event = await eventFromUnknownInput(defaultStackParser, Symbol('foo'));

    expect(event.exception?.values?.[0]).toEqual(
      expect.objectContaining({
        type: 'Error',
        value: 'Symbol(foo)',
      }),
    );
  });

  it('add a synthetic stack trace to DOMException with empty stack traces if attachStacktrace is true', async () => {
    const exception = new DOMException('The string did not match the expected pattern.', 'SyntaxError');
    exception.stack = '';

    const syntheticException = new Error('Test message');
    const event = await eventFromUnknownInput(defaultStackParser, exception, syntheticException, true);
    expect(event.exception?.values?.[0]).toEqual(
      expect.objectContaining({
        mechanism: { handled: true, synthetic: true, type: 'generic' },
        stacktrace: {
          frames: expect.arrayContaining([expect.any(Object), expect.any(Object)]),
        },
        type: 'SyntaxError',
        value: 'The string did not match the expected pattern.',
      }),
    );
  });

  it('preserves DOMException type when stack is an empty string', () => {
    const exception = new DOMException('The string did not match the expected pattern.', 'SyntaxError');
    exception.stack = '';

    const event = eventFromUnknownInput(defaultStackParser, exception, new Error('synthetic'), true);

    expect(event.exception?.values?.[0]).toMatchObject({
      type: 'SyntaxError',
      value: 'The string did not match the expected pattern.',
    });
  });

  it('add a synthetic stack trace to DOMException without a stack traces property if attachStacktrace is true', async () => {
    const exception = new DOMException('The string did not match the expected pattern.', 'SyntaxError');
    delete exception.stack;

    const syntheticException = new Error('Test message');
    const event = await eventFromUnknownInput(defaultStackParser, exception, syntheticException, true);
    expect(event.exception?.values?.[0]).toEqual(
      expect.objectContaining({
        mechanism: { handled: true, synthetic: true, type: 'generic' },
        stacktrace: {
          frames: expect.arrayContaining([expect.any(Object), expect.any(Object)]),
        },
        type: 'Error',
        value: 'SyntaxError: The string did not match the expected pattern.',
      }),
    );
  });

  it("doesn't add a synthetic stack trace to DOMException with empty stack traces if attachStacktrace is false", async () => {
    const exception = new DOMException('The string did not match the expected pattern.', 'SyntaxError');
    exception.stack = '';

    const syntheticException = new Error('Test message');
    const event = await eventFromUnknownInput(defaultStackParser, exception, syntheticException, false);
    expect(event.exception?.values?.[0]).toEqual({
      type: 'SyntaxError',
      value: 'The string did not match the expected pattern.',
    });
  });

  it("doesn't add a synthetic stack trace to DOMException with stack traces if attachStacktrace is true", async () => {
    const exception = new DOMException('The string did not match the expected pattern.', 'SyntaxError');
    exception.stack = 'SyntaxError\n    at <anonymous>:1:2';

    const syntheticException = new Error('Test message');
    const event = await eventFromUnknownInput(defaultStackParser, exception, syntheticException, true);
    expect(event.exception?.values?.[0]).toEqual(
      expect.objectContaining({
        stacktrace: {
          frames: [
            {
              colno: 2,
              filename: '<anonymous>',
              function: '?',
              in_app: true,
              lineno: 1,
            },
          ],
        },
        type: 'SyntaxError',
        value: 'The string did not match the expected pattern.',
      }),
    );
  });

  it('does not set the deprecated DOMException.code as an event tag', () => {
    const exception = new DOMException('Permission denied', 'NotAllowedError');

    const event = eventFromUnknownInput(defaultStackParser, exception);

    expect(event.exception?.values?.[0]?.type).toBe('NotAllowedError');
    expect(event.tags).toBeUndefined();
  });
});

describe('extractMessage', () => {
  it('should extract message from a standard Error object', () => {
    const error = new Error('Test error message');
    const message = extractMessage(error);
    expect(message).toBe('Test error message');
  });

  it('should extract message from a WebAssembly.Exception object', () => {
    // https://developer.mozilla.org/en-US/docs/WebAssembly/JavaScript_interface/Exception/Exception#examples
    // @ts-expect-error - WebAssembly.Tag is a valid constructor
    const tag = new WebAssembly.Tag({ parameters: ['i32', 'f32'] });
    // @ts-expect-error - WebAssembly.Exception is a valid constructor
    const wasmException = new WebAssembly.Exception(tag, [42, 42.3]);

    const message = extractMessage(wasmException);
    expect(message).toBe('wasm exception');
  });

  it('should extract nested error message', () => {
    const nestedError = {
      message: {
        error: new Error('Nested error message'),
      },
    };
    const message = extractMessage(nestedError as any);
    expect(message).toBe('Nested error message');
  });

  it('should return "No error message" if message is undefined', () => {
    const error = new Error();
    error.message = undefined as any;
    const message = extractMessage(error);
    expect(message).toBe('No error message');
  });
});

describe('extractName', () => {
  it('should extract name from a standard Error object', () => {
    const error = new Error('Test error message');
    const name = extractType(error);
    expect(name).toBe('Error');
  });

  it('should extract name from a WebAssembly.Exception object', () => {
    // https://developer.mozilla.org/en-US/docs/WebAssembly/JavaScript_interface/Exception/Exception#examples
    // @ts-expect-error - WebAssembly.Tag is a valid constructor
    const tag = new WebAssembly.Tag({ parameters: ['i32', 'f32'] });
    // @ts-expect-error - WebAssembly.Exception is a valid constructor
    const wasmException = new WebAssembly.Exception(tag, [42, 42.3]);

    const name = extractType(wasmException);
    expect(name).toBe('WebAssembly.Exception');
  });

  it('should return undefined if name is not present', () => {
    const error = new Error('Test error message');
    error.name = undefined as any;
    const name = extractType(error);
    expect(name).toBeUndefined();
  });
});

describe('eventFromMessage ', () => {
  it('creates an event from a string message', async () => {
    const event = await eventFromMessage(defaultStackParser, 'Test message');
    expect(event).toEqual({
      level: 'info',
      message: 'Test message',
    });
  });

  it('creates an event with a synthetic stack trace if attachStacktrace is true', async () => {
    const syntheticException = new Error('Test message');
    const event = await eventFromMessage(defaultStackParser, 'Test message', 'info', { syntheticException }, true);
    expect(event.exception?.values?.[0]).toEqual(
      expect.objectContaining({
        mechanism: { handled: true, synthetic: true, type: 'generic' },
        stacktrace: {
          frames: expect.arrayContaining([expect.any(Object), expect.any(Object)]),
        },
        value: 'Test message',
      }),
    );
  });

  it("doesn't add a synthetic stack trace if attachStacktrace is false, even if one is passed-", async () => {
    const syntheticException = new Error('Test message');
    const event = await eventFromMessage(defaultStackParser, 'Test message', 'info', { syntheticException }, false);
    expect(event.exception).toBeUndefined();
  });
});

describe('__sentry_fetch_url_host__ error enhancement', () => {
  it('should enhance error message when __sentry_fetch_url_host__ property is present', () => {
    const error = new Error('Failed to fetch');
    // Simulate what fetch instrumentation does
    addNonEnumerableProperty(error, '__sentry_fetch_url_host__', 'example.com');

    const message = extractMessage(error);

    expect(message).toBe('Failed to fetch (example.com)');
  });

  it('should not enhance error message when property is missing', () => {
    const error = new Error('Failed to fetch');

    const message = extractMessage(error);

    expect(message).toBe('Failed to fetch');
  });

  it('should preserve original error message unchanged', () => {
    const error = new Error('Failed to fetch');
    addNonEnumerableProperty(error, '__sentry_fetch_url_host__', 'api.example.com');

    // Original error message should still be accessible
    expect(error.message).toBe('Failed to fetch');

    // But Sentry exception should have enhanced message
    const message = extractMessage(error);
    expect(message).toBe('Failed to fetch (api.example.com)');
  });

  it.each([
    { message: 'Failed to fetch', host: 'example.com', expected: 'Failed to fetch (example.com)' },
    { message: 'Load failed', host: 'api.test.com', expected: 'Load failed (api.test.com)' },
    {
      message: 'NetworkError when attempting to fetch resource.',
      host: 'localhost:3000',
      expected: 'NetworkError when attempting to fetch resource. (localhost:3000)',
    },
  ])('should work with all network error types ($message)', ({ message, host, expected }) => {
    const error = new Error(message);

    addNonEnumerableProperty(error, '__sentry_fetch_url_host__', host);

    const enhancedMessage = extractMessage(error);
    expect(enhancedMessage).toBe(expected);
  });

  it('should not enhance if property value is not a string', () => {
    const error = new Error('Failed to fetch');
    addNonEnumerableProperty(error, '__sentry_fetch_url_host__', 123); // Not a string

    const message = extractMessage(error);
    expect(message).toBe('Failed to fetch');
  });

  it('should handle errors with stack traces', () => {
    const error = new Error('Failed to fetch');
    error.stack = 'TypeError: Failed to fetch\n    at fetch (test.js:1:1)';
    addNonEnumerableProperty(error, '__sentry_fetch_url_host__', 'example.com');

    const message = extractMessage(error);
    expect(message).toBe('Failed to fetch (example.com)');
  });

  it('should preserve hostname with port', () => {
    const error = new Error('Failed to fetch');
    addNonEnumerableProperty(error, '__sentry_fetch_url_host__', 'localhost:8080');

    const message = extractMessage(error);
    expect(message).toBe('Failed to fetch (localhost:8080)');
  });
});

describe('stack stored by the fetch instrumentation', () => {
  it('uses the stored stack for an error without a stack and drops the instrumentation frame', () => {
    const error = new TypeError('Load failed');
    Reflect.deleteProperty(error, 'stack');
    addNonEnumerableProperty(
      error,
      '__sentry_fetch_stack__',
      [
        'Error',
        '    at Object.apply (http://localhost/sentry.js:70:30)',
        '    at loadUsers (http://localhost/app.js:10:5)',
        '    at main (http://localhost/app.js:20:3)',
      ].join('\n'),
    );

    const event = eventFromUnknownInput(defaultStackParser, error);

    expect(event.exception?.values?.[0]?.stacktrace?.frames?.map(frame => frame.function)).toEqual([
      'main',
      'loadUsers',
    ]);
  });
});
