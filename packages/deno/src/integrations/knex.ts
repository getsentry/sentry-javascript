import { knexIntegration } from '@sentry/server-utils';

/**
 * Create spans for `knex` queries under Deno.
 *
 * @deprecated Use `knexIntegration` instead. This alias will be removed
 * in a future major.
 */
export const denoKnexIntegration = knexIntegration;
