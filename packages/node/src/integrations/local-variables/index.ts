import type { Integration } from '@sentry/core';
import type { LocalVariablesIntegrationOptions } from './common';
import { localVariablesAsyncIntegration } from './local-variables-async';

/**
 * Adds the values of local variables to the stack frames of captured exceptions. Active when `includeLocalVariables:
 * true` is set.
 */
export const localVariablesIntegration = (options: LocalVariablesIntegrationOptions = {}): Integration => {
  return localVariablesAsyncIntegration(options);
};
