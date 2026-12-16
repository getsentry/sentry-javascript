import type { Client } from '@sentry/core';
import type { VercelAiChannelOptions } from './vercel-ai-dc-subscriber';

// The eve instrumentation records eve's `ai` calls from eve's events, with the Vercel AI integration's options.
const optionsByClient = new WeakMap<Client, VercelAiChannelOptions>();

export function setVercelAiOptions(client: Client, options: VercelAiChannelOptions): void {
  optionsByClient.set(client, options);
}

export function getVercelAiOptions(client: Client | undefined): VercelAiChannelOptions {
  return (client && optionsByClient.get(client)) ?? {};
}
