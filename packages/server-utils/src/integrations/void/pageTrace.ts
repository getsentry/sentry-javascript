import { getIsolationScope, getTraceMetaTags, GLOBAL_OBJ } from '@sentry/core';

const CACHEABLE_RENDER = 'voidCacheableRender';

// Void runs each build-time render in this store. Old Void versions have no store, so their pages get no trace.
const PRERENDER_STORE = Symbol.for('void.prerenderContext.v1');

type AnyFunction = (...args: unknown[]) => unknown;

/**
 * Marks the requests that Void renders for its page cache. A Sentry bundler plugin adds the call to the Worker entry
 * of the app.
 *
 * @internal Only meant for Sentry-internal SDK usage.
 * @hidden
 */
export function wrapVoidCacheableRender<T extends AnyFunction>(render: T): T {
  return ((...args) => {
    // On the scope and not on the request, because `c.rewrite()` makes a new request.
    getIsolationScope().setSDKProcessingMetadata({ [CACHEABLE_RENDER]: true });
    return render(...args);
  }) as T;
}

/**
 * Adds the trace meta tags to the `<head>` of a Void page, next to its stylesheets. The JSON response for a
 * client-side navigation has no asset tags, so it does not change. A Sentry bundler plugin adds the call to the
 * module that Void generates.
 *
 * @param hasPlatformCache the cache of the Void platform is in front of the app
 *
 * @internal Only meant for Sentry-internal SDK usage.
 * @hidden
 */
export function wrapVoidPageAssetTags<T extends AnyFunction>(getAssetTags: T, hasPlatformCache: boolean): T {
  return (async (...args) => {
    const assetTags = (await getAssetTags(...args)) as { css?: unknown } | undefined;
    if (typeof assetTags?.css !== 'string' || isReusedPage(args[0] as Request, hasPlatformCache)) {
      return assetTags;
    }
    return { ...assetTags, css: getTraceMetaTags() + assetTags.css };
  }) as T;
}

/** Whether other visitors can get the same HTML. They must not continue the trace of this render. */
function isReusedPage(request: Request, hasPlatformCache: boolean): boolean {
  const prerenderStore = (GLOBAL_OBJ as { [PRERENDER_STORE]?: { getStore(): unknown } })[PRERENDER_STORE];
  if (!prerenderStore || prerenderStore.getStore()) {
    return true;
  }

  // The platform does not tell the app if it caches a page, but it never caches a request with credentials.
  if (hasPlatformCache) {
    return !request.headers.has('cookie') && !request.headers.has('authorization');
  }

  return !!getIsolationScope().getScopeData().sdkProcessingMetadata[CACHEABLE_RENDER];
}
