import { dataloaderIntegration } from '@sentry/server-utils';

/**
 * Traces loads and batches of `dataloader`.
 *
 * @deprecated Use `dataloaderIntegration` instead. This alias will be
 * removed in a future major.
 */
export const denoDataloaderIntegration = dataloaderIntegration;
