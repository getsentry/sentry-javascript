import type { ExecutionContext, ExportedHandler } from '@cloudflare/workers-types';
// A namespace import keeps a missing `withEnv` export a missing property instead of a module linking error.
import * as cloudflareWorkers from 'cloudflare:workers';
import { _INTERNAL_captureOptionsSetByUser, applySdkMetadata } from '@sentry/core';
import { nitroIntegration } from '@sentry/server-utils';
import type { CloudflareOptions } from './client';
import { instrumentDurableObjectWithSentry } from './durableobject';
import { withSentry } from './withSentry';

// The build of a Nitro app imports this module into its Worker entry. It is not part of the main entry point, because
// `cloudflare:workers` only resolves in a Worker.

type OptionsCallback = (env: unknown) => CloudflareOptions;
// `any` keeps `tsc` from relating the full `DurableObjectState` and `DurableObject` types, which hangs the type build.
// oxlint-disable-next-line typescript/no-explicit-any
type NitroDurableObjectClass = new (state: any, env: unknown) => any;
type Method = (this: unknown, ...args: unknown[]) => unknown;
type WithEnv = <T>(env: unknown, callback: () => T) => T;

/**
 * Wraps the default export of the Nitro Worker entry with `withSentry`. Each handler runs with the `env` that
 * `withSentry` instruments as the `env` of `cloudflare:workers`, so db0 of Nitro 3 reads instrumented D1 bindings.
 */
export function wrapNitroCloudflareEntryWithSentry<Handler extends object>(
  optionsCallback: OptionsCallback,
  handler: Handler,
): Handler {
  const handlerWithEnv = Object.fromEntries(
    Object.entries(handler).map(([name, value]) => [
      name,
      typeof value === 'function'
        ? (event: unknown, env: unknown, context: ExecutionContext): unknown =>
            runWithEnv(env, () => (value as Method).call(handler, event, env, context))
        : value,
    ]),
  ) as ExportedHandler;

  return withSentry(optionsCallback, handlerWithEnv) as Handler;
}

/**
 * Wraps the Durable Object class of the Nitro Worker entry with `instrumentDurableObjectWithSentry`. Each method runs
 * with the instrumented `this.env` as the `env` of `cloudflare:workers`.
 */
export function wrapNitroDurableObjectWithSentry(
  optionsCallback: OptionsCallback,
  NitroDurableObject: NitroDurableObjectClass,
): NitroDurableObjectClass {
  class NitroDurableObjectWithEnv extends NitroDurableObject {}

  for (const name of Object.getOwnPropertyNames(NitroDurableObject.prototype)) {
    const method: unknown = Object.getOwnPropertyDescriptor(NitroDurableObject.prototype, name)?.value;
    if (name === 'constructor' || typeof method !== 'function') {
      continue;
    }

    // Frameworks can read the name of a method, so the wrapper keeps it.
    const { [name]: methodWithEnv } = {
      [name](this: { env?: unknown }, ...args: unknown[]): unknown {
        return runWithEnv(this.env, () => (method as Method).apply(this, args));
      },
    };
    Object.defineProperty(NitroDurableObjectWithEnv.prototype, name, {
      value: methodWithEnv,
      writable: true,
      configurable: true,
    });
  }

  return instrumentDurableObjectWithSentry(optionsCallback, NitroDurableObjectWithEnv);
}

/**
 * Adds what a Nitro app needs to the options that `sentryCloudflareVitePlugin` passes to the wrappers above:
 * `nitroIntegration` and the SDK metadata. `optionsCallback` returns `undefined` when all options come from `env`.
 */
export function withNitroOptions(optionsCallback: (env: unknown) => CloudflareOptions | undefined): OptionsCallback {
  return env => {
    const userOptions = _INTERNAL_captureOptionsSetByUser({ ...optionsCallback(env) });
    const { integrations: userIntegrations } = userOptions;

    const options: CloudflareOptions = {
      ...userOptions,
      integrations: defaultIntegrations => {
        const integrations = [...defaultIntegrations, nitroIntegration()];
        return typeof userIntegrations === 'function'
          ? userIntegrations(integrations)
          : [...integrations, ...(userIntegrations ?? [])];
      },
    };
    applySdkMetadata(options, 'nitro', ['cloudflare']);
    return options;
  };
}

function runWithEnv(env: unknown, callback: () => unknown): unknown {
  // workerd versions from before March 2025 have no `withEnv`.
  const { withEnv } = cloudflareWorkers as { withEnv?: WithEnv };
  return withEnv && env !== undefined && !readsFromWorkersEnv(env, withEnv) ? withEnv(env, callback) : callback();
}

/**
 * `@cloudflare/vitest-plugin` calls the handlers with the `env` of `cloudflare:workers`, and `withSentry` passes on a
 * proxy of it, so an identity check does not find it. That `env` reads from the value of `withEnv`. As that value, it
 * would read from itself without end.
 */
function readsFromWorkersEnv(env: unknown, withEnv: WithEnv): boolean {
  const probe = Symbol();
  return withEnv({ [probe]: true }, () => (env as Record<symbol, unknown>)[probe] === true);
}
