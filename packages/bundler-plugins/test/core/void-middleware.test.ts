import { beforeAll, describe, expect, it } from 'vitest';
import { createVoidMiddlewareRule } from '../../src/core/void-middleware';
import { loadParser } from '../../src/rewriter/parse';
import { createCallSiteRewriter } from '../../src/rewriter/rewriter';

const voidMiddlewareRule = createVoidMiddlewareRule('@sentry/node');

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

  it('does not change the middleware of an app that Void did not generate', () => {
    expect(createCallSiteRewriter([voidMiddlewareRule]).transform(ROUTES_MODULE, '/app/src/index.ts')).toBeNull();
  });
});
