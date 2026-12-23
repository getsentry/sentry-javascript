import { beforeAll, describe, expect, it } from 'vitest';
import { createVoidPageTraceRule } from '../../src/core/void-page-trace';
import { loadParser } from '../../src/rewriter/parse';
import { createCallSiteRewriter } from '../../src/rewriter/rewriter';

beforeAll(async () => {
  await loadParser();
});

describe('voidPageTraceRule', () => {
  // The E2E app covers the builds without this cache.
  it.each([
    ['has the cache of the Void platform in front of it', '{"managedDispatch":true}'],
    ['does not say which cache it has', '{}'],
  ])('tells the SDK about the platform cache when the build %s', (_, options) => {
    const result = createCallSiteRewriter([createVoidPageTraceRule('@sentry/cloudflare')]).transform(
      `const __routingRuntime = __createRoutingRuntime(app, ${options});
const getPagesAssetTags = __createClientAssetTags({ kind: "pages" }, __loadPagesManifest);
`,
      'virtual:void-routes',
    );

    expect((result as { code: string }).code).toContain(
      'const getPagesAssetTags = __sentryPageAssetTags(__createClientAssetTags({ kind: "pages" }, __loadPagesManifest), true);',
    );
  });
});
