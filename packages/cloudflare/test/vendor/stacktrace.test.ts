import { describe, expect, it } from 'vitest';
import { defaultStackParser } from '../../src/vendor/stacktrace';

describe('defaultStackParser', () => {
  it('does not mark frames of workerd runtime modules as in-app', () => {
    const stack = [
      'Error: boom',
      '    at Channel.publish (node:diagnostics_channel:117:9)',
      '    at EventEmitter.emit (node-internal:events:203:15)',
      '    at handler (index.js:12:5)',
    ].join('\n');

    const frames = defaultStackParser(stack);

    expect(frames).toEqual([
      {
        filename: 'index.js',
        abs_path: '/index.js',
        module: 'index',
        function: 'handler',
        lineno: 12,
        colno: 5,
        in_app: true,
      },
      {
        filename: 'node-internal:events',
        abs_path: 'node-internal:events',
        module: 'node-internal:events',
        function: 'EventEmitter.emit',
        lineno: 203,
        colno: 15,
        in_app: false,
        platform: 'node',
      },
      {
        filename: 'node:diagnostics_channel',
        abs_path: 'node:diagnostics_channel',
        module: 'node:diagnostics_channel',
        function: 'Channel.publish',
        lineno: 117,
        colno: 9,
        in_app: false,
        platform: 'node',
      },
    ]);
  });
});
