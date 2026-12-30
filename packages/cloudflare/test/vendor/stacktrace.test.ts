import { describe, expect, it } from 'vitest';
import { defaultStackParser } from '../../src/vendor/stacktrace';

describe('defaultStackParser', () => {
  it('does not mark frames of workerd runtime modules as in-app', () => {
    const stack = [
      'Error: boom',
      '    at D1DatabaseSessionAlwaysPrimary._sendOrThrow (cloudflare-internal:d1-api:139:19)',
      '    at workerd:per-isolate/bootstrap:10:3',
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
      {
        filename: 'workerd:per-isolate/bootstrap',
        abs_path: 'workerd:per-isolate/bootstrap',
        module: 'bootstrap',
        function: '?',
        lineno: 10,
        colno: 3,
        in_app: false,
        platform: 'node',
      },
      {
        filename: 'cloudflare-internal:d1-api',
        abs_path: 'cloudflare-internal:d1-api',
        module: 'cloudflare-internal:d1-api',
        function: 'D1DatabaseSessionAlwaysPrimary._sendOrThrow',
        lineno: 139,
        colno: 19,
        in_app: false,
        platform: 'node',
      },
    ]);
  });
});
