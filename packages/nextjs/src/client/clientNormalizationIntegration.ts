import { defineIntegration } from '@sentry/core';
import { rewriteFramesIntegration } from '@sentry/react';

// The 8 hex char names come from Next.js' `lib` split chunks cache group, which only holds single large
// `node_modules` modules. App Router builds ship React DOM in such a chunk instead of the `framework` chunk.
// `turbopack-` chunks only hold the Turbopack runtime. The characters of their hash depend on the Next.js version.
// They are in `immutable/` with `supportsImmutableAssets`, which is on by default on Vercel.
// Chunk URLs have a `?dpl=` query if the app has a `deploymentId`, for example with Vercel's skew protection.
const NEXTJS_INTERNAL_CHUNK_REGEX =
  /\/_next\/static\/(?:immutable\/)?chunks\/(?:(?:main-|main-app-|polyfills-|webpack-|framework-|framework\.)[0-9a-f]+|[0-9a-f]{8}[-.][0-9a-f]+|turbopack-[\w.~-]+)\.js(?:\?[^:]*)?(:\d+)*$/;

/**
 * Normalizes the stack frame paths of client-side errors, so they match your uploaded source maps.
 */
export const nextjsClientStackFrameNormalizationIntegration = defineIntegration(
  ({
    assetPrefix,
    basePath,
    rewriteFramesAssetPrefixPath,
    experimentalThirdPartyOriginStackFrames,
  }: {
    assetPrefix?: string;
    basePath?: string;
    rewriteFramesAssetPrefixPath: string;
    experimentalThirdPartyOriginStackFrames: boolean;
  }) => {
    const rewriteFramesInstance = rewriteFramesIntegration({
      // Turn `<origin>/<path>/_next/static/...` into `app:///_next/static/...`
      iteratee: frame => {
        if (experimentalThirdPartyOriginStackFrames) {
          // Not sure why but access to global WINDOW from @sentry/Browser causes hideous ci errors
          // oxlint-disable-next-line typescript/prefer-optional-chain no-restricted-globals
          const windowOrigin = typeof window !== 'undefined' && window.location ? window.location.origin : '';
          // A filename starting with the local origin and not ending with JS is most likely JS in HTML which we do not want to rewrite
          if (frame.filename?.startsWith(windowOrigin) && !frame.filename.endsWith('.js')) {
            return frame;
          }

          if (assetPrefix) {
            // If the user defined an asset prefix, we need to strip it so that we can match it with uploaded sourcemaps.
            // assetPrefix always takes priority over basePath.
            if (frame.filename?.startsWith(assetPrefix)) {
              frame.filename = frame.filename.replace(assetPrefix, 'app://');
            }
          } else if (basePath) {
            // If the user defined a base path, we need to strip it to match with uploaded sourcemaps.
            // We should only do this for same-origin filenames though, so that third party assets are not rewritten.
            try {
              const { origin: frameOrigin } = new URL(frame.filename as string);
              if (frameOrigin === windowOrigin) {
                frame.filename = frame.filename?.replace(frameOrigin, 'app://').replace(basePath, '');
              }
            } catch {
              // Filename wasn't a properly formed URL, so there's nothing we can do
            }
          }
        } else {
          try {
            const { origin } = new URL(frame.filename as string);
            frame.filename = frame.filename?.replace(origin, 'app://').replace(rewriteFramesAssetPrefixPath, '');
          } catch {
            // Filename wasn't a properly formed URL, so there's nothing we can do
          }
        }

        // We need to URI-decode the filename because Next.js has wildcard routes like "/users/[id].js" which show up as "/users/%5id%5.js" in Error stacktraces.
        // The corresponding sources that Next.js generates have proper brackets so we also need proper brackets in the frame so that source map resolving works.
        if (experimentalThirdPartyOriginStackFrames) {
          if (frame.filename?.includes('/_next')) {
            frame.filename = decodeURI(frame.filename);
          }
        } else if (frame.filename?.startsWith('app:///_next')) {
          frame.filename = decodeURI(frame.filename);
        }

        if (frame.filename?.match(NEXTJS_INTERNAL_CHUNK_REGEX)) {
          // We don't care about these frames. It's Next.js internal code.
          frame.in_app = false;
        }

        return frame;
      },
    });

    return {
      ...rewriteFramesInstance,
      name: 'NextjsClientStackFrameNormalization',
    };
  },
);
