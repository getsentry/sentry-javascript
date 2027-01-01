import * as diagnosticsChannel from '../../utils/diagnosticsChannel';
import {
  HTTP_REQUEST_METHOD,
  RPC_METHOD,
  RPC_SYSTEM_NAME,
  SENTRY_OP,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { HTTP_SERVER, RPC } from '@sentry/conventions/op';
import {
  captureException,
  getActiveSpan,
  getClient,
  getIsolationScope,
  getRootSpan,
  INTERNAL_setSegmentNameSourceIfSegment,
  isObjectLike,
  normalize,
  setNormalizationDepthOverrideHint,
  type Span,
  spanToJSON,
  startInactiveSpan,
  updateSpanName,
  withScope,
} from '@sentry/core';
import { CHANNELS } from '../../orchestrion/channels';
import type { OrchestrionChannelContext } from '../../orchestrion/types';
import { bindTracingChannelToSpan, safeChannelCallback } from '../../tracing-channel';

const ORPC_ORIGIN = 'auto.rpc.orpc';

// Root spans already named after a procedure. Nested in-process calls, such as a procedure that calls
// another through a server-side client, must not rename them to the inner procedure.
const renamedRootSpans = new WeakSet<Span>();

// Errors that a procedure call rejected with, kept until `RPCHandler` encodes them into a response. The first
// call to see an error wins, so an error that escapes nested calls keeps the path of the procedure that threw it.
const procedureErrors = new WeakMap<object, ProcedureOptions | undefined>();

// Set on the output of an event iterator procedure. `handlerOwned` is set once `RPCHandler` streams it, because
// only then does oRPC swallow its errors. A server-side client hands them to the code that consumes the iterator.
const STREAM_STATE = Symbol('sentry.orpc.stream');

interface StreamState {
  handlerOwned: boolean;
}

/** Decides whether an error thrown by an oRPC procedure is captured as an issue. */
export type ORPCShouldHandleError = (error: unknown) => boolean;

interface ProcedureOptions {
  path?: unknown;
  input?: unknown;
}

// The codes of oRPC's default error status map with a 5xx status. Other codes, including custom ones, map to 4xx.
const SERVER_ERROR_CODES = new Set([
  'INTERNAL_SERVER_ERROR',
  'NOT_IMPLEMENTED',
  'BAD_GATEWAY',
  'SERVICE_UNAVAILABLE',
  'GATEWAY_TIMEOUT',
]);

/**
 * Captures every error except `ORPCError`s that oRPC responds to with a 4xx status, such as `NOT_FOUND` or
 * input validation failures, and abort errors. oRPC responds to any error other than an `ORPCError` with a 500.
 */
export function defaultShouldHandleError(error: unknown): boolean {
  if (!isObjectLike(error)) {
    return true;
  }
  if (error.name === 'AbortError') {
    return false;
  }
  if (error.name === 'ORPCError') {
    return typeof error.code === 'string' && SERVER_ERROR_CODES.has(error.code);
  }
  return true;
}

/**
 * Traces oRPC procedure calls and captures the errors that `RPCHandler` turns into error responses.
 *
 * `executeProcedureInternal` runs the middleware chain and the handler of one procedure call. It also runs for
 * server-side clients (`createRouterClient`, `call`), whose errors go back to the caller, so it only records the
 * span and remembers the error. The capture happens in `RPCHandlerCodec#encodeError`, where oRPC encodes an error
 * into a response that no HTTP error handler sees.
 */
export function instrumentORPC(shouldHandleError: ORPCShouldHandleError): void {
  const { channel } = bindTracingChannelToSpan(
    diagnosticsChannel.tracingChannel<OrchestrionChannelContext>(CHANNELS.ORPC_EXECUTE_PROCEDURE),
    data => startProcedureSpan(getProcedureOptions(data)),
  );

  channel.subscribe({
    asyncEnd(data) {
      safeChannelCallback(() => {
        if (data.error === undefined) {
          trackAsyncIteratorErrors(data.result, getProcedureOptions(data), shouldHandleError);
        }
      });
    },
    error(data) {
      safeChannelCallback(() => {
        rememberProcedureError(data.error, getProcedureOptions(data));
      });
    },
  });

  diagnosticsChannel.tracingChannel<OrchestrionChannelContext>(CHANNELS.ORPC_ENCODE_OUTPUT).start.subscribe(message => {
    safeChannelCallback(() => {
      const [output, , path] = (message as OrchestrionChannelContext).arguments;
      // Since 2.0.0-beta.52, this is a new iterator around the output of the procedure, without our state.
      const state = trackAsyncIteratorErrors(output, { path }, shouldHandleError);
      if (state) {
        state.handlerOwned = true;
      }
    });
  });

  diagnosticsChannel.tracingChannel<OrchestrionChannelContext>(CHANNELS.ORPC_ENCODE_ERROR).start.subscribe(message => {
    safeChannelCallback(() => {
      const [error, , path] = (message as OrchestrionChannelContext).arguments;
      captureHandlerError(error, path, shouldHandleError);
    });
  });
}

function getProcedureOptions(data: OrchestrionChannelContext): ProcedureOptions | undefined {
  return data.arguments[1] as ProcedureOptions | undefined;
}

function getProcedurePath(options: ProcedureOptions | undefined): string | undefined {
  const path = options?.path;
  return Array.isArray(path) && path.length > 0 ? path.join('/') : undefined;
}

function startProcedureSpan(options: ProcedureOptions | undefined): ReturnType<typeof startInactiveSpan> {
  const path = getProcedurePath(options);
  const name = path ?? 'orpc procedure';

  // The HTTP route is the same catch-all for every procedure, or missing for a plain `http` server.
  const activeSpan = getActiveSpan();
  if (path && activeSpan) {
    const rootSpan = getRootSpan(activeSpan);
    if (!renamedRootSpans.has(rootSpan) && spanToJSON(rootSpan).attributes[SENTRY_OP] === HTTP_SERVER) {
      renamedRootSpans.add(rootSpan);
      const method = spanToJSON(rootSpan).attributes[HTTP_REQUEST_METHOD];
      const transactionName = typeof method === 'string' ? `${method} ${path}` : path;
      updateSpanName(rootSpan, transactionName);
      INTERNAL_setSegmentNameSourceIfSegment(rootSpan, 'route');
      getIsolationScope().setTransactionName(transactionName);
    }
  }

  return startInactiveSpan({
    name,
    attributes: {
      [SENTRY_OP]: RPC,
      [SENTRY_ORIGIN]: ORPC_ORIGIN,
      [RPC_SYSTEM_NAME]: 'orpc',
      ...(path && { [RPC_METHOD]: path }),
    },
  });
}

function rememberProcedureError(error: unknown, options: ProcedureOptions | undefined): void {
  if (isObjectLike(error) && !procedureErrors.has(error)) {
    procedureErrors.set(error, options);
  }
}

function captureHandlerError(error: unknown, path: unknown, shouldHandleError: ORPCShouldHandleError): void {
  // `RPCHandler` wraps errors that are not `ORPCError`s in an `INTERNAL_SERVER_ERROR` with the original as `cause`.
  const cause = isObjectLike(error) ? error.cause : undefined;
  for (const candidate of [error, cause]) {
    if (isObjectLike(candidate) && procedureErrors.has(candidate)) {
      captureProcedureError(candidate, procedureErrors.get(candidate), shouldHandleError);
      return;
    }
  }

  // Not thrown by a procedure, for example by an interceptor of the handler.
  const isWrapped =
    isObjectLike(error) && error.name === 'ORPCError' && error.code === 'INTERNAL_SERVER_ERROR' && cause !== undefined;
  captureProcedureError(isWrapped ? cause : error, { path }, shouldHandleError);
}

function captureProcedureError(
  error: unknown,
  options: ProcedureOptions | undefined,
  shouldHandleError: ORPCShouldHandleError,
): void {
  if (!shouldHandleError(error)) {
    return;
  }

  withScope(scope => {
    scope.setContext('orpc', getProcedureContext(options));
    captureException(error, { mechanism: { type: ORPC_ORIGIN, handled: false } });
  });
}

// Event iterator procedures fail while the output is consumed, after the procedure call has resolved.
function trackAsyncIteratorErrors(
  output: unknown,
  options: ProcedureOptions | undefined,
  shouldHandleError: ORPCShouldHandleError,
): StreamState | undefined {
  if (!isObjectLike(output) || typeof output.next !== 'function' || !(Symbol.asyncIterator in output)) {
    return undefined;
  }
  // A procedure that returns the iterator of a nested call: the inner call already tracks it.
  if (STREAM_STATE in output) {
    return output[STREAM_STATE] as StreamState;
  }

  const state: StreamState = { handlerOwned: false };
  output[STREAM_STATE] = state;

  const next = output.next as (...args: unknown[]) => Promise<unknown>;
  output.next = async function (this: unknown, ...args: unknown[]): Promise<unknown> {
    try {
      return await next.apply(this, args);
    } catch (error) {
      safeChannelCallback(() => {
        rememberProcedureError(error, options);
        if (state.handlerOwned) {
          captureHandlerError(error, options?.path, shouldHandleError);
        }
      });
      throw error;
    }
  };

  return state;
}

function getProcedureContext(options: ProcedureOptions | undefined): Record<string, unknown> {
  const context: Record<string, unknown> = {
    procedure_path: getProcedurePath(options),
  };

  const client = getClient();
  if (client?.getDataCollectionOptions().httpBodies.includes('incomingRequest') && options?.input !== undefined) {
    context.input = normalize(options.input);
    setNormalizationDepthOverrideHint(context, 1 + (client.getOptions().normalizeDepth ?? 5));
  }

  return context;
}
