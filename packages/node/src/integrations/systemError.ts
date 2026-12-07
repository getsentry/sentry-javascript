import * as util from 'node:util';
import type { DefinedIntegration, IntegrationFn } from '@sentry/core';

const INTEGRATION_NAME = 'NodeSystemError' as const;

type SystemErrorContext = {
  dest?: string; // If present, the file path destination when reporting a file system error
  errno: number; // The system-provided error number
  path?: string; // If present, the file path when reporting a file system error
};

type SystemError = Error & SystemErrorContext;

function isSystemError(error: unknown): error is SystemError {
  if (!(error instanceof Error)) {
    return false;
  }

  if (!('errno' in error) || typeof error.errno !== 'number') {
    return false;
  }

  // Older Bun versions don't implement getSystemErrorMap
  // https://github.com/oven-sh/bun/issues/22872
  if (typeof util.getSystemErrorMap !== 'function') {
    return false;
  }

  // Appears this is the recommended way to check for Node.js SystemError
  // https://github.com/nodejs/node/issues/46869
  return util.getSystemErrorMap().has(error.errno);
}

type Options = {
  /**
   * If true, includes the `path` and `dest` properties in the error context.
   */
  includePaths?: boolean;
};

const _systemErrorIntegration = ((options: Options = {}) => {
  return {
    name: INTEGRATION_NAME,
    _options: options,
    processEvent: (event, hint, client) => {
      if (!isSystemError(hint.originalException)) {
        return event;
      }

      const error = hint.originalException;

      const errorContext: SystemErrorContext = {
        ...(error as SystemErrorContext),
      };

      if (!client.getDataCollectionOptions().userInfo && options.includePaths !== true) {
        delete errorContext.path;
        delete errorContext.dest;
      }

      event.contexts = {
        ...event.contexts,
        node_system_error: errorContext,
      };

      for (const exception of event.exception?.values || []) {
        if (exception.value) {
          if (error.path && exception.value.includes(error.path)) {
            exception.value = exception.value.replace(`'${error.path}'`, '').trim();
          }
          if (error.dest && exception.value.includes(error.dest)) {
            exception.value = exception.value.replace(`'${error.dest}'`, '').trim();
          }
        }
      }

      return event;
    },
  };
}) satisfies IntegrationFn;

/**
 * Captures context for Node.js SystemError errors.
 */
export const systemErrorIntegration: DefinedIntegration<typeof _systemErrorIntegration> = _systemErrorIntegration;
