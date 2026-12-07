import { escapeStringForRegex, rewriteFramesIntegration } from '@sentry/core';
import type { DefinedIntegration, IntegrationFn } from '@sentry/core';

const _distDirRewriteFramesIntegration = ((options: { distDirName: string }) => {
  const { distDirName } = options;
  const distDirAbsPath = distDirName.replace(/(\/|\\)$/, ''); // We strip trailing slashes because "app:///_next" also doesn't have one

  // Normally we would use `path.resolve` to obtain the absolute path we will strip from the stack frame to align with
  // the uploaded artifacts, however we don't have access to that API in edge so we need to be a bit more lax.
  // oxlint-disable-next-line sdk/no-regexp-constructor -- user input is escaped
  const SOURCEMAP_FILENAME_REGEX = new RegExp(`.*${escapeStringForRegex(distDirAbsPath)}`);

  const rewriteFramesIntegrationInstance = rewriteFramesIntegration({
    iteratee: frame => {
      frame.filename = frame.filename?.replace(SOURCEMAP_FILENAME_REGEX, 'app:///_next');
      return frame;
    },
  });

  return {
    ...rewriteFramesIntegrationInstance,
    name: 'DistDirRewriteFrames',
    _options: options,
  };
}) satisfies IntegrationFn;

export const distDirRewriteFramesIntegration: DefinedIntegration<typeof _distDirRewriteFramesIntegration> =
  _distDirRewriteFramesIntegration;
