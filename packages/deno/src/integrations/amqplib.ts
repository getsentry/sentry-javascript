import { amqplibIntegration } from '@sentry/server-utils';

/**
 * Create spans for `amqplib` publish/consume operations under Deno.
 *
 * @deprecated Use `amqplibIntegration` instead. This alias will be
 * removed in a future major.
 */
export const denoAmqplibIntegration = amqplibIntegration;
