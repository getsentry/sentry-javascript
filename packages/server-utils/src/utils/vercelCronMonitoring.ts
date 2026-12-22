import type { Client, Scope } from '@sentry/core';
import { getClient, getIsolationScope } from '@sentry/core';

export const monitoredVercelCronRequests = new WeakMap<Client, WeakSet<Scope>>();

/** Whether the current request already has a Vercel cron check-in. */
export function isVercelCronRequestMonitored(): boolean {
  const client = getClient();
  return !!client && monitoredVercelCronRequests.get(client)?.has(getIsolationScope()) === true;
}
