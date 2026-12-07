import type { DefinedIntegration, IntegrationFn } from '@sentry/core';
import { escapeStringForRegex, rewriteFramesIntegration } from '@sentry/core';
import * as path from 'path';

const _distDirRewriteFramesIntegration = ((options: { distDirName: string }) => {
  const { distDirName } = options;

  // nextjs always puts the build directory at the project root level, which is also where you run `next start` from, so
  // we can read in the project directory from the currently running process
  const distDirAbsPath = path.resolve(distDirName).replace(/(\/|\\)$/, ''); // We strip trailing slashes because "app:///_next" also doesn't have one

  // oxlint-disable-next-line sdk/no-regexp-constructor -- user input is escaped
  const SOURCEMAP_FILENAME_REGEX = new RegExp(escapeStringForRegex(distDirAbsPath));

  const rewriteFramesInstance = rewriteFramesIntegration({
    iteratee: frame => {
      frame.filename = frame.filename?.replace(SOURCEMAP_FILENAME_REGEX, 'app:///_next');
      return frame;
    },
  });

  return {
    ...rewriteFramesInstance,
    name: 'DistDirRewriteFrames',
    _options: options,
  };
}) satisfies IntegrationFn;

export const distDirRewriteFramesIntegration: DefinedIntegration<typeof _distDirRewriteFramesIntegration> =
  _distDirRewriteFramesIntegration;
