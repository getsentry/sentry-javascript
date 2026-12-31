import type { Client } from '../client';
import { defineIntegration } from '../integration';
import { addMetadataToStackFrames, stripMetadataFromStackFrames } from '../metadata';
import type { EventItem } from '../types/envelope';
import type { Event, EventHint } from '../types/event';
import type { StackFrame } from '../types/stackframe';
import { forEachEnvelopeItem } from '../utils/envelope';
import { isError } from '../utils/is';
import { getFramesFromEvent, STACKTRACE_FRAME_LIMIT } from '../utils/stacktrace';

interface Options {
  /**
   * Keys that have been provided in the Sentry bundler plugin via the the `applicationKey` option, identifying your bundles.
   *
   * - Webpack plugin: https://www.npmjs.com/package/@sentry/webpack-plugin#applicationkey
   * - Vite plugin: https://www.npmjs.com/package/@sentry/vite-plugin#applicationkey
   * - Esbuild plugin: https://www.npmjs.com/package/@sentry/esbuild-plugin#applicationkey
   * - Rollup plugin: https://www.npmjs.com/package/@sentry/rollup-plugin#applicationkey
   */
  filterKeys: string[];

  /**
   * Defines how the integration should behave. "Third-Party Stack Frames" are stack frames that did not come from files marked with a matching bundle key.
   *
   * You can define the behaviour with one of 4 modes:
   * - `drop-error-if-contains-third-party-frames`: Drop error events that contain at least one third-party stack frame.
   * - `drop-error-if-exclusively-contains-third-party-frames`: Drop error events that exclusively contain third-party stack frames.
   * - `apply-tag-if-contains-third-party-frames`: Keep all error events, but apply a `third_party_code: true` tag in case the error contains at least one third-party stack frame.
   * - `apply-tag-if-exclusively-contains-third-party-frames`: Keep all error events, but apply a `third_party_code: true` tag in case the error contains exclusively third-party stack frames.
   *
   * If you chose the mode to only apply tags, the tags can then be used in Sentry to filter your issue stream by entering `!third_party_code:True` in the search bar.
   */
  behaviour:
    | 'drop-error-if-contains-third-party-frames'
    | 'drop-error-if-exclusively-contains-third-party-frames'
    | 'apply-tag-if-contains-third-party-frames'
    | 'apply-tag-if-exclusively-contains-third-party-frames';

  /**
   * Whether frames that are internal to the Sentry SDK are excluded from the third-party frame detection.
   *
   * @default false
   */
  ignoreSentryInternalFrames?: boolean;
}

/**
 * This integration allows you to filter out, or tag error events that do not come from user code marked with a bundle key via the Sentry bundler plugins.
 */
export const thirdPartyErrorFilterIntegration = defineIntegration((options: Options) => {
  const ignoreSentryInternalFrames = options.ignoreSentryInternalFrames ?? false;

  return {
    name: 'ThirdPartyErrorsFilter' as const,
    setup(client) {
      // We need to strip metadata from stack frames before sending them to Sentry since these are client side only.
      client.on('beforeEnvelope', envelope => {
        forEachEnvelopeItem(envelope, (item, type) => {
          if (type === 'event') {
            const event = Array.isArray(item) ? (item as EventItem)[1] : undefined;

            if (event) {
              stripMetadataFromStackFrames(event);
              item[1] = event;
            }
          }
        });
      });

      client.on('applyFrameMetadata', event => {
        // Only apply stack frame metadata to error events
        if (event.type) {
          return;
        }

        const stackParser = client.getOptions().stackParser;
        addMetadataToStackFrames(stackParser, event);
      });
    },

    processEvent(event, hint, client) {
      const sentryWrappedFrameIndex = ignoreSentryInternalFrames
        ? getCatchSiteFrameIndex(event, hint.sentryWrappedCatchSite, client)
        : undefined;
      const replaySetterFrameIndex = ignoreSentryInternalFrames
        ? getCatchSiteFrameIndex(event, getReplaySetterCatchSite(hint), client)
        : undefined;
      const fetchFrame = ignoreSentryInternalFrames ? getFetchInstrumentationFrame(event, hint) : undefined;
      const frameKeys = getBundleKeysForAllFramesWithFilenames(
        event,
        ignoreSentryInternalFrames,
        sentryWrappedFrameIndex,
        replaySetterFrameIndex,
        fetchFrame,
      );

      if (frameKeys) {
        const arrayMethod =
          options.behaviour === 'drop-error-if-contains-third-party-frames' ||
          options.behaviour === 'apply-tag-if-contains-third-party-frames'
            ? 'some'
            : 'every';

        const behaviourApplies = frameKeys[arrayMethod](keys => !keys.some(key => options.filterKeys.includes(key)));

        if (behaviourApplies) {
          const shouldDrop =
            options.behaviour === 'drop-error-if-contains-third-party-frames' ||
            options.behaviour === 'drop-error-if-exclusively-contains-third-party-frames';
          if (shouldDrop) {
            return null;
          } else {
            event.tags = {
              ...event.tags,
              third_party_code: true,
            };
          }
        }
      }

      return event;
    },
  };
});

/** Returns the error that the input setter hook of Replay (rrweb) created when it caught the original exception. */
function getReplaySetterCatchSite(hint: EventHint): unknown {
  return (hint.originalException as { __rrweb_catch_site__?: unknown } | undefined)?.__rrweb_catch_site__;
}

/**
 * Finds the frame of the SDK wrapper function that caught the error, also in minified code.
 *
 * The wrapper passes an error created in its `catch` block. Below the wrapper, that error's stack has the
 * same frames as the stack of the caught error. So the wrapper is the frame right above those shared frames.
 * When in doubt, this returns `undefined`, so that no application frame is ever skipped by mistake.
 */
function getCatchSiteFrameIndex(event: Event, catchSiteError: unknown, client: Client): number | undefined {
  const values = event.exception?.values;
  const frames = values?.length === 1 ? values[0]?.stacktrace?.frames : undefined;
  if (!isError(catchSiteError) || !catchSiteError.stack || !frames) {
    return undefined;
  }

  // A stack that is this long may have lost its oldest frames, so the wrapper may not be in it.
  const stackTraceLimit = (Error as { stackTraceLimit?: unknown }).stackTraceLimit;
  if (
    frames.length >= STACKTRACE_FRAME_LIMIT ||
    (typeof stackTraceLimit === 'number' && frames.length >= stackTraceLimit)
  ) {
    return undefined;
  }

  let catchSiteFrames: StackFrame[];
  try {
    catchSiteFrames = client.getOptions().stackParser(catchSiteError.stack);
  } catch {
    // A custom stack parser may throw. Throwing in `processEvent` would drop the event.
    return undefined;
  }

  // Frames are ordered oldest first, so the last catch-site frame is the wrapper itself.
  const wrapperIndex = catchSiteFrames.length - 1;
  const catchSideWrapperFrame = catchSiteFrames[wrapperIndex];
  const originalErrorWrapperFrame = frames[wrapperIndex];
  // The column differs: the error was thrown at the call of the wrapped function, not in the `catch` block.
  if (
    !catchSideWrapperFrame ||
    !originalErrorWrapperFrame ||
    originalErrorWrapperFrame.function !== catchSideWrapperFrame.function ||
    originalErrorWrapperFrame.filename !== catchSideWrapperFrame.filename
  ) {
    return undefined;
  }

  for (let i = 0; i < wrapperIndex; i++) {
    if (!isSameFrame(frames[i], catchSiteFrames[i])) {
      return undefined;
    }
  }

  return wrapperIndex;
}

function isSameFrame(a: StackFrame | undefined, b: StackFrame | undefined): boolean {
  return (
    !!a && !!b && a.filename === b.filename && a.function === b.function && a.lineno === b.lineno && a.colno === b.colno
  );
}

/** Checks if a frame is Sentry-internal via the `sentryWrapped` catch site, function name, or source patterns. */
function isSentryInternalFrame(frame: StackFrame, frameIndex: number, sentryWrappedFrameIndex?: number): boolean {
  if (frameIndex === sentryWrappedFrameIndex) {
    return true;
  }

  // Only match the last frame (index 0 in reversed stack)
  if (frameIndex !== 0) {
    return false;
  }

  // Match by function name (works when function names survive bundling but source patterns don't)
  if (frame.function === 'sentryWrapped') {
    return true;
  }

  if (!frame.context_line || !frame.filename) {
    return false;
  }

  // Match by source code patterns (works in development / unbundled builds)
  if (
    !frame.filename.includes('sentry') ||
    !frame.filename.includes('helpers') || // Filename would look something like this: 'node_modules/@sentry/browser/build/npm/esm/helpers.js'
    !frame.context_line.includes(SENTRY_INTERNAL_FN_APPLY) // Must have context_line with the exact fn.apply pattern
  ) {
    return false;
  }

  // Check pre_context array for comment pattern
  if (frame.pre_context) {
    const len = frame.pre_context.length;
    for (let i = 0; i < len; i++) {
      if (frame.pre_context[i]?.includes(SENTRY_INTERNAL_COMMENT)) {
        return true;
      }
    }
  }

  return false;
}

/** Returns the frame of the SDK fetch instrumentation, which is the innermost frame of the original exception. */
function getFetchInstrumentationFrame(event: Event, hint: EventHint): StackFrame | undefined {
  const originalException = hint.originalException as { __sentry_fetch_frame__?: boolean } | undefined;
  if (!originalException?.__sentry_fetch_frame__) {
    return undefined;
  }

  const values = event.exception?.values;
  const frames = values?.[values.length - 1]?.stacktrace?.frames;
  return frames?.[frames.length - 1];
}

function getBundleKeysForAllFramesWithFilenames(
  event: Event,
  ignoreSentryInternalFrames?: boolean,
  sentryWrappedFrameIndex?: number,
  replaySetterFrameIndex?: number,
  fetchFrame?: StackFrame,
): string[][] | undefined {
  const frames = getFramesFromEvent(event);

  if (!frames) {
    return undefined;
  }

  return frames
    .filter((frame, index) => {
      // Exclude frames without a filename
      if (!frame.filename) {
        return false;
      }
      // Exclude frames without location info, since these are likely native code or built-ins.
      // JS frames have lineno/colno, WASM frames have instruction_addr instead.
      if (frame.lineno == null && frame.colno == null && frame.instruction_addr == null) {
        return false;
      }
      if (frame === fetchFrame || index === replaySetterFrameIndex) {
        return false;
      }
      // Optionally ignore Sentry internal frames
      return !ignoreSentryInternalFrames || !isSentryInternalFrame(frame, index, sentryWrappedFrameIndex);
    })
    .map(frame => {
      if (!frame.module_metadata) {
        return [];
      }
      return Object.keys(frame.module_metadata)
        .filter(key => key.startsWith(BUNDLER_PLUGIN_APP_KEY_PREFIX))
        .map(key => key.slice(BUNDLER_PLUGIN_APP_KEY_PREFIX.length));
    });
}

const BUNDLER_PLUGIN_APP_KEY_PREFIX = '_sentryBundlerPluginAppKey:';
const SENTRY_INTERNAL_COMMENT = 'Attempt to invoke user-land function';
const SENTRY_INTERNAL_FN_APPLY = 'fn.apply(this, wrappedArguments)';
