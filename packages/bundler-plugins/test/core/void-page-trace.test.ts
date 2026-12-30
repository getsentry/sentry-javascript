import { beforeAll, describe, expect, it } from 'vitest';
import { createVoidPageTraceRule } from '../../src/core/void-page-trace';
import { loadParser } from '../../src/rewriter/parse';
import { createCallSiteRewriter } from '../../src/rewriter/rewriter';

beforeAll(async () => {
  await loadParser();
});

describe('voidPageTraceRule', () => {
  // The E2E app covers the builds that cannot have this cache.
  it('tells the SDK that a plain Worker build can have the platform cache', () => {
    const result = createCallSiteRewriter([createVoidPageTraceRule('@sentry/cloudflare')]).transform(
      'const __routingRuntime = __createRoutingRuntime(app, {"dev":false,"nodeTarget":false,"managedDispatch":false});',
      'virtual:void-routes',
    );

    expect((result as { code: string }).code).toContain('__sentryTraceHeader(true);');
  });
});
