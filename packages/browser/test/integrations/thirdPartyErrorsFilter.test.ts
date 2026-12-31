import type { Client, Event } from '@sentry/core';
import { thirdPartyErrorFilterIntegration } from '@sentry/core';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultStackParser } from '../../src/stack-parsers';

// The stacks in these tests were recorded with Playwright in real browsers.
//
// `app.js` is a minified first-party bundle that holds the SDK, so `sentryWrapped` is named `r`.
// `third.js` is a third-party script, loaded as-is:
//
//   setTimeout(wrap(function thirdPartyTimeout() { throw new Error('timeout'); }), 0);
//   img.addEventListener('error', wrap(function thirdPartyAsyncListener() { throw new Error('async'); }));
//   function setup() {
//     iframe.addEventListener('load', wrap(function thirdPartyListener() { throw new Error('sync'); }));
//     document.body.appendChild(iframe); // fires `load` right away
//   }
//   setup();
//
// `errorStack` is the stack of the thrown error.
// `catchSiteStack` is the stack of the error that `sentryWrapped` creates in its `catch` block.
//
// In the input setter tests, the wrapper is the setter hook of Replay (rrweb), which keeps the name `set`:
//
//   function fillInput(input, value) {
//     Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
//   }
//   fillInput(null, 'text');

const APP_METADATA = { '_sentryBundlerPluginAppKey:my-app': true };
const client = { getOptions: () => ({ stackParser: defaultStackParser }) } as unknown as Client;

describe('thirdPartyErrorFilterIntegration with ignoreSentryInternalFrames', () => {
  const originalStackTraceLimit = Error.stackTraceLimit;

  afterEach(() => {
    Error.stackTraceLimit = originalStackTraceLimit;
  });

  describe('Chrome', () => {
    it('skips the wrapper frame of a setTimeout callback', async () => {
      const errorStack = [
        'Error: timeout',
        '    at thirdPartyTimeout (http://example.com/third.js:2:54)',
        '    at r (http://example.com/app.js:3:69)', // sentryWrapped
      ];
      const catchSiteStack = ['Error', '    at r (http://example.com/app.js:3:118)'];

      const frames = defaultStackParser(errorStack.join('\n')).map(frame =>
        frame.filename === 'http://example.com/app.js' ? { ...frame, module_metadata: APP_METADATA } : frame,
      );
      const event: Event = { exception: { values: [{ type: 'Error', stacktrace: { frames } }] } };
      const catchSite = new Error();
      catchSite.stack = catchSiteStack.join('\n');

      const integration = thirdPartyErrorFilterIntegration({
        behaviour: 'apply-tag-if-exclusively-contains-third-party-frames',
        filterKeys: ['my-app'],
        ignoreSentryInternalFrames: true,
      });
      const result = await integration.processEvent?.(event, { sentryWrappedCatchSite: catchSite }, client);

      expect(result?.tags).toEqual({ third_party_code: true });
    });

    it('skips the wrapper frame of an async event listener', async () => {
      // Chrome adds the receiver to the name of the wrapper frame: `Image.r`.
      const errorStack = [
        'Error: async',
        '    at Image.thirdPartyAsyncListener (http://example.com/third.js:5:79)',
        '    at Image.r (http://example.com/app.js:3:69)', // sentryWrapped
      ];
      const catchSiteStack = ['Error', '    at Image.r (http://example.com/app.js:3:118)'];

      const frames = defaultStackParser(errorStack.join('\n')).map(frame =>
        frame.filename === 'http://example.com/app.js' ? { ...frame, module_metadata: APP_METADATA } : frame,
      );
      const event: Event = { exception: { values: [{ type: 'Error', stacktrace: { frames } }] } };
      const catchSite = new Error();
      catchSite.stack = catchSiteStack.join('\n');

      const integration = thirdPartyErrorFilterIntegration({
        behaviour: 'apply-tag-if-exclusively-contains-third-party-frames',
        filterKeys: ['my-app'],
        ignoreSentryInternalFrames: true,
      });
      const result = await integration.processEvent?.(event, { sentryWrappedCatchSite: catchSite }, client);

      expect(result?.tags).toEqual({ third_party_code: true });
    });

    it('skips the wrapper frame of a sync event listener', async () => {
      // The listener runs inside `appendChild`, so the wrapper is not the oldest frame.
      const errorStack = [
        'Error: sync',
        '    at HTMLIFrameElement.thirdPartyListener (http://example.com/third.js:9:78)',
        '    at HTMLIFrameElement.r (http://example.com/app.js:3:69)', // sentryWrapped
        '    at setup (http://example.com/third.js:10:17)',
        '    at http://example.com/third.js:12:1',
      ];
      const catchSiteStack = [
        'Error',
        '    at HTMLIFrameElement.r (http://example.com/app.js:3:118)',
        '    at setup (http://example.com/third.js:10:17)',
        '    at http://example.com/third.js:12:1',
      ];

      const frames = defaultStackParser(errorStack.join('\n')).map(frame =>
        frame.filename === 'http://example.com/app.js' ? { ...frame, module_metadata: APP_METADATA } : frame,
      );
      const event: Event = { exception: { values: [{ type: 'Error', stacktrace: { frames } }] } };
      const catchSite = new Error();
      catchSite.stack = catchSiteStack.join('\n');

      const integration = thirdPartyErrorFilterIntegration({
        behaviour: 'apply-tag-if-exclusively-contains-third-party-frames',
        filterKeys: ['my-app'],
        ignoreSentryInternalFrames: true,
      });
      const result = await integration.processEvent?.(event, { sentryWrappedCatchSite: catchSite }, client);

      expect(result?.tags).toEqual({ third_party_code: true });
    });

    it('does not skip an app frame when the stack was cut at Error.stackTraceLimit', async () => {
      // The wrapper calls an app function, also named `r`, that calls a third-party function 9 frames deep:
      //
      //   window.appTask = function r() { return thirdPartyDeep(8); };
      //   setTimeout(wrap(appTask), 0);
      //
      // Chrome keeps only the 10 newest frames, so the wrapper is not in the stack. The oldest frame is now the
      // app's `r`, with the same name and file as the wrapper. It must not be skipped.
      Error.stackTraceLimit = 10;
      const errorStack = [
        'Error: deep',
        '    at thirdPartyDeep (http://example.com/third.js:1:44)',
        '    at thirdPartyDeep (http://example.com/third.js:1:70)',
        '    at thirdPartyDeep (http://example.com/third.js:1:70)',
        '    at thirdPartyDeep (http://example.com/third.js:1:70)',
        '    at thirdPartyDeep (http://example.com/third.js:1:70)',
        '    at thirdPartyDeep (http://example.com/third.js:1:70)',
        '    at thirdPartyDeep (http://example.com/third.js:1:70)',
        '    at thirdPartyDeep (http://example.com/third.js:1:70)',
        '    at thirdPartyDeep (http://example.com/third.js:1:70)',
        '    at r (http://example.com/app.js:5:40)', // appTask, not sentryWrapped
      ];
      const catchSiteStack = ['Error', '    at r (http://example.com/app.js:3:118)'];

      const frames = defaultStackParser(errorStack.join('\n')).map(frame =>
        frame.filename === 'http://example.com/app.js' ? { ...frame, module_metadata: APP_METADATA } : frame,
      );
      const event: Event = { exception: { values: [{ type: 'Error', stacktrace: { frames } }] } };
      const catchSite = new Error();
      catchSite.stack = catchSiteStack.join('\n');

      const integration = thirdPartyErrorFilterIntegration({
        behaviour: 'apply-tag-if-exclusively-contains-third-party-frames',
        filterKeys: ['my-app'],
        ignoreSentryInternalFrames: true,
      });
      const result = await integration.processEvent?.(event, { sentryWrappedCatchSite: catchSite }, client);

      expect(result?.tags).toBeUndefined();
    });

    it('skips the Replay setter frame of an input', async () => {
      const errorStack = [
        'TypeError: Illegal invocation',
        '    at set (http://example.com/app.js:1:202)', // Replay setter
        '    at fillInput (http://example.com/third.js:2:76)',
        '    at http://example.com/third.js:4:1',
      ];
      const catchSiteStack = [
        'Error',
        '    at set (http://example.com/app.js:1:234)',
        '    at fillInput (http://example.com/third.js:2:76)',
        '    at http://example.com/third.js:4:1',
      ];

      const frames = defaultStackParser(errorStack.join('\n')).map(frame =>
        frame.filename === 'http://example.com/app.js' ? { ...frame, module_metadata: APP_METADATA } : frame,
      );
      const event: Event = { exception: { values: [{ type: 'Error', stacktrace: { frames } }] } };
      const catchSite = new Error();
      catchSite.stack = catchSiteStack.join('\n');
      const originalException = Object.assign(new Error(), { __rrweb_catch_site__: catchSite });

      const integration = thirdPartyErrorFilterIntegration({
        behaviour: 'apply-tag-if-exclusively-contains-third-party-frames',
        filterKeys: ['my-app'],
        ignoreSentryInternalFrames: true,
      });
      const result = await integration.processEvent?.(event, { originalException }, client);

      expect(result?.tags).toEqual({ third_party_code: true });
    });

    it('does not skip an app frame below the Replay setter frame', async () => {
      // The value is an object of the app, and the setter runs its `toString`, which throws.
      const errorStack = [
        'Error: app',
        '    at Object.toString (http://example.com/app.js:1:550)',
        '    at HTMLInputElement.set [as value] (http://example.com/app.js:1:202)', // Replay setter
        '    at fillInput (http://example.com/third.js:2:76)',
        '    at http://example.com/third.js:4:1',
      ];
      const catchSiteStack = [
        'Error',
        '    at HTMLInputElement.set [as value] (http://example.com/app.js:1:234)',
        '    at fillInput (http://example.com/third.js:2:76)',
        '    at http://example.com/third.js:4:1',
      ];

      const frames = defaultStackParser(errorStack.join('\n')).map(frame =>
        frame.filename === 'http://example.com/app.js' ? { ...frame, module_metadata: APP_METADATA } : frame,
      );
      const event: Event = { exception: { values: [{ type: 'Error', stacktrace: { frames } }] } };
      const catchSite = new Error();
      catchSite.stack = catchSiteStack.join('\n');
      const originalException = Object.assign(new Error(), { __rrweb_catch_site__: catchSite });

      const integration = thirdPartyErrorFilterIntegration({
        behaviour: 'apply-tag-if-exclusively-contains-third-party-frames',
        filterKeys: ['my-app'],
        ignoreSentryInternalFrames: true,
      });
      const result = await integration.processEvent?.(event, { originalException }, client);

      expect(result?.tags).toBeUndefined();
    });
  });

  describe('Firefox', () => {
    it('skips the wrapper frame of a setTimeout callback', async () => {
      // Firefox adds the `setTimeout` call as an async frame, so the wrapper is not the oldest frame.
      const errorStack = [
        'thirdPartyTimeout@http://example.com/third.js:2:54',
        'r@http://example.com/app.js:3:69', // sentryWrapped
        'setTimeout handler*@http://example.com/third.js:2:11',
      ];
      const catchSiteStack = [
        'r@http://example.com/app.js:3:118',
        'setTimeout handler*@http://example.com/third.js:2:11',
      ];

      const frames = defaultStackParser(errorStack.join('\n')).map(frame =>
        frame.filename === 'http://example.com/app.js' ? { ...frame, module_metadata: APP_METADATA } : frame,
      );
      const event: Event = { exception: { values: [{ type: 'Error', stacktrace: { frames } }] } };
      const catchSite = new Error();
      catchSite.stack = catchSiteStack.join('\n');

      const integration = thirdPartyErrorFilterIntegration({
        behaviour: 'apply-tag-if-exclusively-contains-third-party-frames',
        filterKeys: ['my-app'],
        ignoreSentryInternalFrames: true,
      });
      const result = await integration.processEvent?.(event, { sentryWrappedCatchSite: catchSite }, client);

      expect(result?.tags).toEqual({ third_party_code: true });
    });

    it('skips the wrapper frame of an async event listener', async () => {
      // Firefox adds the `addEventListener` call as an async frame, so the wrapper is not the oldest frame.
      const errorStack = [
        'thirdPartyAsyncListener@http://example.com/third.js:5:79',
        'r@http://example.com/app.js:3:69', // sentryWrapped
        'EventListener.handleEvent*@http://example.com/third.js:5:5',
      ];
      const catchSiteStack = [
        'r@http://example.com/app.js:3:118',
        'EventListener.handleEvent*@http://example.com/third.js:5:5',
      ];

      const frames = defaultStackParser(errorStack.join('\n')).map(frame =>
        frame.filename === 'http://example.com/app.js' ? { ...frame, module_metadata: APP_METADATA } : frame,
      );
      const event: Event = { exception: { values: [{ type: 'Error', stacktrace: { frames } }] } };
      const catchSite = new Error();
      catchSite.stack = catchSiteStack.join('\n');

      const integration = thirdPartyErrorFilterIntegration({
        behaviour: 'apply-tag-if-exclusively-contains-third-party-frames',
        filterKeys: ['my-app'],
        ignoreSentryInternalFrames: true,
      });
      const result = await integration.processEvent?.(event, { sentryWrappedCatchSite: catchSite }, client);

      expect(result?.tags).toEqual({ third_party_code: true });
    });

    it('skips the wrapper frame of a sync event listener', async () => {
      const errorStack = [
        'thirdPartyListener@http://example.com/third.js:9:78',
        'r@http://example.com/app.js:3:69', // sentryWrapped
        'setup@http://example.com/third.js:10:17',
        '@http://example.com/third.js:12:1',
      ];
      const catchSiteStack = [
        'r@http://example.com/app.js:3:118',
        'setup@http://example.com/third.js:10:17',
        '@http://example.com/third.js:12:1',
      ];

      const frames = defaultStackParser(errorStack.join('\n')).map(frame =>
        frame.filename === 'http://example.com/app.js' ? { ...frame, module_metadata: APP_METADATA } : frame,
      );
      const event: Event = { exception: { values: [{ type: 'Error', stacktrace: { frames } }] } };
      const catchSite = new Error();
      catchSite.stack = catchSiteStack.join('\n');

      const integration = thirdPartyErrorFilterIntegration({
        behaviour: 'apply-tag-if-exclusively-contains-third-party-frames',
        filterKeys: ['my-app'],
        ignoreSentryInternalFrames: true,
      });
      const result = await integration.processEvent?.(event, { sentryWrappedCatchSite: catchSite }, client);

      expect(result?.tags).toEqual({ third_party_code: true });
    });
  });

  describe('WebKit', () => {
    it('skips the wrapper frame of a setTimeout callback', async () => {
      const errorStack = [
        'thirdPartyTimeout@http://example.com/third.js:2:63',
        'r@http://example.com/app.js:3:74', // sentryWrapped
      ];
      const catchSiteStack = ['r@http://example.com/app.js:3:127'];

      const frames = defaultStackParser(errorStack.join('\n')).map(frame =>
        frame.filename === 'http://example.com/app.js' ? { ...frame, module_metadata: APP_METADATA } : frame,
      );
      const event: Event = { exception: { values: [{ type: 'Error', stacktrace: { frames } }] } };
      const catchSite = new Error();
      catchSite.stack = catchSiteStack.join('\n');

      const integration = thirdPartyErrorFilterIntegration({
        behaviour: 'apply-tag-if-exclusively-contains-third-party-frames',
        filterKeys: ['my-app'],
        ignoreSentryInternalFrames: true,
      });
      const result = await integration.processEvent?.(event, { sentryWrappedCatchSite: catchSite }, client);

      expect(result?.tags).toEqual({ third_party_code: true });
    });

    it('skips the wrapper frame of an async event listener', async () => {
      const errorStack = [
        'thirdPartyAsyncListener@http://example.com/third.js:5:88',
        'r@http://example.com/app.js:3:74', // sentryWrapped
      ];
      const catchSiteStack = ['r@http://example.com/app.js:3:127'];

      const frames = defaultStackParser(errorStack.join('\n')).map(frame =>
        frame.filename === 'http://example.com/app.js' ? { ...frame, module_metadata: APP_METADATA } : frame,
      );
      const event: Event = { exception: { values: [{ type: 'Error', stacktrace: { frames } }] } };
      const catchSite = new Error();
      catchSite.stack = catchSiteStack.join('\n');

      const integration = thirdPartyErrorFilterIntegration({
        behaviour: 'apply-tag-if-exclusively-contains-third-party-frames',
        filterKeys: ['my-app'],
        ignoreSentryInternalFrames: true,
      });
      const result = await integration.processEvent?.(event, { sentryWrappedCatchSite: catchSite }, client);

      expect(result?.tags).toEqual({ third_party_code: true });
    });

    it('skips the wrapper frame of a sync event listener', async () => {
      // The listener runs inside `appendChild`, so the wrapper is not the oldest frame.
      const errorStack = [
        'thirdPartyListener@http://example.com/third.js:9:87',
        'r@http://example.com/app.js:3:74', // sentryWrapped
        'appendChild@[native code]',
        'setup@http://example.com/third.js:10:28',
        'global code@http://example.com/third.js:12:6',
      ];
      const catchSiteStack = [
        'r@http://example.com/app.js:3:127',
        'appendChild@[native code]',
        'setup@http://example.com/third.js:10:28',
        'global code@http://example.com/third.js:12:6',
      ];

      const frames = defaultStackParser(errorStack.join('\n')).map(frame =>
        frame.filename === 'http://example.com/app.js' ? { ...frame, module_metadata: APP_METADATA } : frame,
      );
      const event: Event = { exception: { values: [{ type: 'Error', stacktrace: { frames } }] } };
      const catchSite = new Error();
      catchSite.stack = catchSiteStack.join('\n');

      const integration = thirdPartyErrorFilterIntegration({
        behaviour: 'apply-tag-if-exclusively-contains-third-party-frames',
        filterKeys: ['my-app'],
        ignoreSentryInternalFrames: true,
      });
      const result = await integration.processEvent?.(event, { sentryWrappedCatchSite: catchSite }, client);

      expect(result?.tags).toEqual({ third_party_code: true });
    });

    it('skips the Replay setter frame of an input', async () => {
      // WebKit adds a frame for the native setter below the wrapper.
      const errorStack = [
        'value@[native code]',
        'set@http://example.com/app.js:1:206', // Replay setter
        'fillInput@http://example.com/third.js:2:80',
        'global code@http://example.com/third.js:4:10',
      ];
      const catchSiteStack = [
        'set@http://example.com/app.js:1:239',
        'fillInput@http://example.com/third.js:2:80',
        'global code@http://example.com/third.js:4:10',
      ];

      const frames = defaultStackParser(errorStack.join('\n')).map(frame =>
        frame.filename === 'http://example.com/app.js' ? { ...frame, module_metadata: APP_METADATA } : frame,
      );
      const event: Event = { exception: { values: [{ type: 'Error', stacktrace: { frames } }] } };
      const catchSite = new Error();
      catchSite.stack = catchSiteStack.join('\n');
      const originalException = Object.assign(new Error(), { __rrweb_catch_site__: catchSite });

      const integration = thirdPartyErrorFilterIntegration({
        behaviour: 'apply-tag-if-exclusively-contains-third-party-frames',
        filterKeys: ['my-app'],
        ignoreSentryInternalFrames: true,
      });
      const result = await integration.processEvent?.(event, { originalException }, client);

      expect(result?.tags).toEqual({ third_party_code: true });
    });
  });
});
