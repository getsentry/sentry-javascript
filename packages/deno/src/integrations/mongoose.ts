import { mongooseIntegration } from '@sentry/server-utils';

/**
 * Create spans for `mongoose` queries.
 *
 * @deprecated Use `mongooseIntegration` instead. This alias will be
 * removed in a future major.
 */
export const denoMongooseIntegration = mongooseIntegration;
