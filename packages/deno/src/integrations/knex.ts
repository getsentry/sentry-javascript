import { knexIntegration } from '@sentry/server-utils';

/**
 * Traces queries made with `knex`.
 *
 * @deprecated Use `knexIntegration` instead. This alias will be removed
 * in a future major.
 */
export const denoKnexIntegration = knexIntegration;
