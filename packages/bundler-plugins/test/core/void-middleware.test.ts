import { beforeAll, describe, expect, it } from 'vitest';
import { voidMiddlewareRule } from '../../src/core/void-middleware';
import { loadParser } from '../../src/rewriter/parse';
import { createCallSiteRewriter } from '../../src/rewriter/rewriter';

beforeAll(async () => {
  await loadParser();
});

// The shape of the module that Void generates.
const ROUTES_MODULE = `import middleware0 from "/app/middleware/01.auth.ts";
import middleware1 from "/app/middleware/admin/index.ts";
const app = new Hono();
app.use(__routingRuntime.contextMiddleware);
app.use("*", __routingRuntime.headerMiddleware(__headerRules));
app.use(middleware0);
app.use(middleware1);
app.get("/api/hello", __createHttpRouteHandler(_load_api_hello_ts, "GET"));
export default app;
`;

describe('voidMiddlewareRule', () => {
  it('marks the middleware of Void for no span and names a middleware file after its path', () => {
    const result = createCallSiteRewriter([voidMiddlewareRule]).transform(ROUTES_MODULE, 'virtual:void-routes');

    expect((result as { code: string }).code).toBe(`import middleware0 from "/app/middleware/01.auth.ts";
import middleware1 from "/app/middleware/admin/index.ts";
const app = new Hono();
app.use(__sentryMiddlewareSpan(__routingRuntime.contextMiddleware, false));
app.use("*", __sentryMiddlewareSpan(__routingRuntime.headerMiddleware(__headerRules), false));
app.use(__sentryMiddlewareSpan(middleware0, "01.auth"));
app.use(__sentryMiddlewareSpan(middleware1, "admin/index"));
app.get("/api/hello", __createHttpRouteHandler(_load_api_hello_ts, "GET"));
export default app;

function __sentryMiddlewareSpan(handler, span) {
  try {
    Object.defineProperty(handler, "__SENTRY_MIDDLEWARE_SPAN__", { value: span });
  } catch {}
  return handler;
}
`);
  });

  it('names the span of the auth middleware of Void', () => {
    const authMiddleware = `async (c, next) => {
  return runVoidAuthMiddleware(c, next, __voidAuthOptions, __voidAuthDatabase);
}`;
    const result = createCallSiteRewriter([voidMiddlewareRule]).transform(
      `const app = new Hono();\napp.use(${authMiddleware});\n`,
      'virtual:void-routes',
    );

    expect((result as { code: string }).code).toContain(
      `app.use(__sentryMiddlewareSpan(${authMiddleware}, "void.auth"));`,
    );
  });

  it('marks the env check that Void adds to the outer app of the Node.js target for no span', () => {
    const result = createCallSiteRewriter([voidMiddlewareRule]).transform(
      'const app = new Hono();\napp.use("*", async (c, next) => next());\n',
      '/app/.void/app.ts',
    );

    expect((result as { code: string }).code).toContain(
      'app.use("*", __sentryMiddlewareSpan(async (c, next) => next(), false));',
    );
  });

  it('wraps each directory middleware and names its span after the path of the file', () => {
    // The dev server of Void imports the namespace of the file. The build imports the default export.
    const result = createCallSiteRewriter([voidMiddlewareRule]).transform(
      `const app = new Hono();
app.get("/admin", __markRouteHandler(__routingRuntime.directoryMiddleware([["routes/_middleware.ts", __directoryGuard0], ["routes/admin/_middleware.tsx", __directoryGuard1.default]], __createHttpRouteHandler(_load_admin_ts, "GET"), __directoryNotFound)));
`,
      'virtual:void-routes',
    );

    expect((result as { code: string }).code)
      .toBe(`import { channel as __sentryChannel } from "node:diagnostics_channel";
const app = new Hono();
app.get("/admin", __markRouteHandler(__routingRuntime.directoryMiddleware([["routes/_middleware.ts", __sentryDirectoryMiddleware(__directoryGuard0, "routes/_middleware")], ["routes/admin/_middleware.tsx", __sentryDirectoryMiddleware(__directoryGuard1.default, "routes/admin/_middleware")]], __createHttpRouteHandler(_load_admin_ts, "GET"), __directoryNotFound)));

function __sentryMiddlewareSpan(handler, span) {
  try {
    Object.defineProperty(handler, "__SENTRY_MIDDLEWARE_SPAN__", { value: span });
  } catch {}
  return handler;
}

function __sentryDirectoryMiddleware(handler, span) {
  if (typeof handler !== "function") return handler;
  __sentryMiddlewareSpan(handler, span);
  return (c, next) => {
    const message = { handler };
    __sentryChannel("sentry:hono:middleware").publish(message);
    return message.handler(c, next);
  };
}
`);
  });

  it('does not change the middleware of an app that Void did not generate', () => {
    expect(createCallSiteRewriter([voidMiddlewareRule]).transform(ROUTES_MODULE, '/app/src/index.ts')).toBeNull();
  });
});
