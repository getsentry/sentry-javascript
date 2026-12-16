import type { MiddlewareHandler } from 'hono';

export const middlewareA: MiddlewareHandler = async function middlewareA(c, next) {
  // Add some delay
  await new Promise(resolve => setTimeout(resolve, 50));
  await next();
};

export const middlewareB: MiddlewareHandler = async function middlewareB(_c, next) {
  // Add some delay
  await new Promise(resolve => setTimeout(resolve, 60));
  await next();
};

let failingMiddlewareCount = 0;
export const failingMiddleware: MiddlewareHandler = async function failingMiddleware(_c, _next) {
  // Each throw gets a unique suffix so the Dedupe integration doesn't collapse the identical errors
  // that several tests (and their retries) trigger through this shared middleware. Tests match on the
  // stable `Middleware error` prefix.
  throw new Error(`Middleware error #${(failingMiddlewareCount += 1)}`);
};
