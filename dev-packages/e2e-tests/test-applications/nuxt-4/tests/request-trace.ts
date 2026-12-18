import { randomUUID } from 'node:crypto';

export function createRequestTrace() {
  const traceId = randomUUID().replaceAll('-', '');
  return { traceId, headers: { 'sentry-trace': `${traceId}-${traceId.slice(0, 16)}-1` } };
}
