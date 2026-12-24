import type { ClientOptions } from '../types/options';

/**
 * Whether the client forwards its envelopes to Spotlight, which works without a DSN.
 */
export function hasSpotlight({ integrations }: Partial<Pick<ClientOptions, 'integrations'>>): boolean {
  return !!integrations?.some(({ name }) => name.startsWith('Spotlight'));
}
