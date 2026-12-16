import { koaIntegration } from '@sentry/server-utils';

/**
 * Create spans for `koa` middleware/router layers under Deno.
 *
 * @deprecated Use `koaIntegration` instead. This alias will be removed
 * in a future major.
 */
export const denoKoaIntegration: typeof koaIntegration = koaIntegration;
