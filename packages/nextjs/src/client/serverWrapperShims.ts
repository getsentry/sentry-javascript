// TODO(v12): Remove this file. These are server-only APIs, and the client exports them only so that modules shared
// with the server don't throw when they call them in the browser.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyFunction = (...args: any[]) => any;

const passthrough = <F extends AnyFunction>(fn: F, _context?: unknown): F => fn;

/** @deprecated This is a server-only API and returns the function unchanged in the browser. The client export will be removed in v12. */
export const wrapServerComponentWithSentry = passthrough;

/** @deprecated This is a server-only API and returns the function unchanged in the browser. The client export will be removed in v12. */
export const wrapRouteHandlerWithSentry = passthrough;

/** @deprecated This is a server-only API and returns the function unchanged in the browser. The client export will be removed in v12. */
export const wrapMiddlewareWithSentry = passthrough;

/** @deprecated This is a server-only API and returns the function unchanged in the browser. The client export will be removed in v12. */
export const wrapGenerationFunctionWithSentry = passthrough;

/** @deprecated This is a server-only API and only calls the action in the browser. The client export will be removed in v12. */
export async function withServerActionInstrumentation(...args: unknown[]): Promise<unknown> {
  return (args[args.length - 1] as AnyFunction)();
}

/** @deprecated This is a server-only API and does nothing in the browser. The client export will be removed in v12. */
export function captureRequestError(..._args: unknown[]): void {
  // noop
}
