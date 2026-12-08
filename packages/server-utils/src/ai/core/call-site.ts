import { debug, getClient, UNKNOWN_FUNCTION } from '@sentry/core';
import type { Span, StackFrame } from '@sentry/core';
import { CODE_FILE_PATH, CODE_FUNCTION_NAME, CODE_LINE_NUMBER } from '@sentry/conventions/attributes';
import { DEBUG_BUILD } from '../../debug-build';

// A direct call to a provider client is 7 frames deep from a tracing channel subscriber. Anthropic's tool runners
// and message threads are up to 26 deep. With a boundary, the first collected frame is usually the call site.
const CALL_SITE_FRAME_LIMIT = 30;

/** The SDK function that user or library code called. Frames from it inward are not the call site. */
export type GenAiCallSiteBoundary = (...args: never[]) => unknown;

type StackHolder = { stack?: unknown };
type PendingCallSite = { holder: StackHolder; calledFromLibrary: boolean };

// `Error.captureStackTrace` only collects the frames. V8 formats `stack` on first access, so that happens once
// the span ends, not while the request starts. Bun formats it right away.
const pendingCallSites = new WeakMap<Span, PendingCallSite>();

/**
 * Records where in the user's code the request of a gen_ai span was made. Call it synchronously, while the
 * caller is on the stack, and only for LLM request spans.
 *
 * Pass `boundary` when the user, or a library, called an SDK function directly, such as a method of an
 * instrumented client: that function and every frame inside it are skipped. Without it, the span was started
 * from inside the instrumented library, such as from a tracing channel subscriber, and the call site is the
 * first in-app frame outside of the library.
 */
export function captureGenAiCallSite(span: Span, boundary?: GenAiCallSiteBoundary): void {
  // Not every runtime has it. Without it, the stack would have to be captured with `new Error()`, which formats
  // it right away.
  if (!(Error.captureStackTrace as typeof Error.captureStackTrace | undefined) || !span.isRecording()) {
    return;
  }

  const holder: StackHolder = {};
  const stackTraceLimit = Error.stackTraceLimit;
  Error.stackTraceLimit = CALL_SITE_FRAME_LIMIT;
  try {
    Error.captureStackTrace(holder, boundary || captureGenAiCallSite);
  } finally {
    Error.stackTraceLimit = stackTraceLimit;
  }
  pendingCallSites.set(span, { holder, calledFromLibrary: !boundary });
}

/** Sets the `code.*` attributes from the call site that {@link captureGenAiCallSite} recorded for the span. */
export function setGenAiCallSiteAttributes(span: Span): void {
  const pending = pendingCallSites.get(span);
  if (!pending) {
    return;
  }
  pendingCallSites.delete(span);

  try {
    const callSite = findCallSite(readFrames(pending.holder), pending.calledFromLibrary);
    if (callSite) {
      span.setAttributes({
        [CODE_FILE_PATH]: callSite.filename,
        // Top-level code in CommonJS files is `Object.?`.
        [CODE_FUNCTION_NAME]: callSite.function?.endsWith(UNKNOWN_FUNCTION) ? undefined : callSite.function,
        [CODE_LINE_NUMBER]: callSite.lineno,
      });
    }
  } catch (error) {
    DEBUG_BUILD && debug.warn('[gen_ai] Could not read the call site', error);
  }
}

// Read the formatted stack, like error events do, so that `Error.prepareStackTrace` hooks and Node's
// `--enable-source-maps` apply to it.
function* readFrames(holder: StackHolder): Generator<StackFrame> {
  const stack = holder.stack;
  const stackParser = getClient()?.getOptions().stackParser;
  if (typeof stack !== 'string' || !stackParser) {
    return;
  }

  for (const line of stack.split('\n')) {
    const frame = stackParser(line)[0];
    if (frame) {
      yield frame;
    }
  }
}

function findCallSite(frames: Iterable<StackFrame>, calledFromLibrary: boolean): StackFrame | undefined {
  // SDK frames are not in-app when the SDK is installed in `node_modules`, but they are when it's linked
  // or bundled. Either way, the library's frames come after them.
  let pastLibrary = !calledFromLibrary;
  for (const frame of frames) {
    // `filenameIsInApp` only recognizes `node_modules/`, not Windows' `node_modules\`.
    if (!frame.in_app || !frame.filename || frame.filename.includes('node_modules\\')) {
      pastLibrary = true;
    } else if (pastLibrary) {
      return frame;
    }
  }
  return undefined;
}
