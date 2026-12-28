// Server-only APIs. The client exports them only so that modules shared with the server still resolve, without
// pulling server code into the browser bundle.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyFunction = (...args: any[]) => any;

const passthrough = <F extends AnyFunction>(fn: F, _context?: unknown): F => fn;

export const wrapServerComponentWithSentry = passthrough;
export const wrapRouteHandlerWithSentry = passthrough;
export const wrapMiddlewareWithSentry = passthrough;
export const wrapGenerationFunctionWithSentry = passthrough;

/** Calls the action without instrumentation. */
export async function withServerActionInstrumentation(...args: unknown[]): Promise<unknown> {
  return (args[args.length - 1] as AnyFunction)();
}

/** Does nothing in the browser. */
export function captureRequestError(..._args: unknown[]): void {
  // noop
}
