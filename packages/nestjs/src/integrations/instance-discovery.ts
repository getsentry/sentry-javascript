import type { Client } from '@sentry/core';
import { parseSemver } from '@sentry/core';

export interface NestInstanceDiscoveryOptions {
  /**
   * Create spans for guards, pipes, interceptors, middleware and exception filters that have no `@Injectable()` or
   * `@Catch()` decorator, such as a guard passed to `app.useGlobalGuards(new MyGuard())` (`@nestjs/core` >=11.2.2).
   *
   * Defaults to `false`.
   */
  traceUndecoratedComponents?: boolean;
}

const instanceDiscoveryClients = new WeakSet<Client>();

/** Enables `traceUndecoratedComponents` for the client. */
export function setInstanceDiscoveryOptions(client: Client, options: NestInstanceDiscoveryOptions): void {
  if (options.traceUndecoratedComponents) {
    instanceDiscoveryClients.add(client);
  }
}

/** Whether `traceUndecoratedComponents` is on for the client. */
export function isInstanceDiscoveryEnabled(client: Client): boolean {
  return instanceDiscoveryClients.has(client);
}

/**
 * Whether this `@nestjs/core` version is one we set `instrument.instanceDecorator` on. Nest reads the option from
 * 11.1.4, but 11.1.29 to 11.2.1 break a single-argument `app.use(fn)` when one is set, and 11.2.2 is the first
 * version that catches an instance decorator that throws.
 */
export function supportsInstanceDecorator(version: string | undefined): boolean {
  if (!version) {
    return false;
  }
  const { major = 0, minor = 0, patch = 0 } = parseSemver(version);
  return major > 11 || (major === 11 && (minor > 2 || (minor === 2 && patch >= 2)));
}
