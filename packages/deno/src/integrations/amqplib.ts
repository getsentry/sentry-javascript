import { amqplibIntegration } from '@sentry/server-utils';

/**
 * Traces messages published and consumed with `amqplib`.
 *
 * @deprecated Use `amqplibIntegration` instead. This alias will be
 * removed in a future major.
 */
export const denoAmqplibIntegration = amqplibIntegration;
