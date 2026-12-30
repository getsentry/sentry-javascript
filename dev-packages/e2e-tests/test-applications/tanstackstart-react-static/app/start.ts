import { createCsrfMiddleware, createStart } from '@tanstack/react-start';
// NOTE: These are NOT wrapped - auto-instrumentation via the Vite plugin will wrap them, and registers the global
// middlewares of the SDK before them
import { globalFunctionMiddleware, globalRequestMiddleware } from './middleware';

// A custom `start.ts` turns off the CSRF protection that Start installs for server functions by default.
const csrfMiddleware = createCsrfMiddleware({ filter: ctx => ctx.handlerType === 'serverFn' });

export const startInstance = createStart(() => {
  return {
    requestMiddleware: [csrfMiddleware, globalRequestMiddleware],
    functionMiddleware: [globalFunctionMiddleware],
  };
});
