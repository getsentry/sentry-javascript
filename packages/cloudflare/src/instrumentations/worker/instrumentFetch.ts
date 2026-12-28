import type { AnyExportedHandler } from '../../types';
import type { env as cloudflareEnv, WorkerEntrypoint } from 'cloudflare:workers';
import type { CloudflareOptions } from '../../client';
import { ensureInstrumented } from '../../instrument';
import { getFinalOptions } from '../../options';
import { wrapRequestHandlerWithInit } from '../../wrapRequestHandlerWithInit';
import { init } from '../../sdk';
import { instrumentContext } from '../../utils/instrumentContext';
import { withUnflushedIsolationScope } from '../../utils/invocationScope';
import { instrumentEnv } from './instrumentEnv';

/**
 * Instruments a fetch handler for ExportedHandler (env/ctx come from args).
 */
export function instrumentExportedHandlerFetch<T extends AnyExportedHandler>(
  handler: T,
  optionsCallback: (env: typeof cloudflareEnv) => CloudflareOptions | undefined,
): void {
  if (!('fetch' in handler) || typeof handler.fetch !== 'function') {
    return;
  }

  handler.fetch = ensureInstrumented(
    handler.fetch,
    original =>
      new Proxy(original, {
        apply(target, thisArg, args: Parameters<NonNullable<T['fetch']>>) {
          const [rawRequest, env, ctx] = args;
          // `T['fetch']` resolves to the structural `AnyHandlerMethod`, whose parameters are
          // `any` — but the fetch event is always a `Request` at runtime.
          const request = rawRequest as Request;

          if (request.method === 'OPTIONS' || request.method === 'HEAD') {
            return withUnflushedIsolationScope(() => target.apply(thisArg, args), ctx);
          }

          const options = getFinalOptions(optionsCallback(env), env);
          const context = instrumentContext(ctx, options);
          args[1] = instrumentEnv(env, options, ctx);
          args[2] = context;

          return wrapRequestHandlerWithInit({ options, request, context }, () => target.apply(thisArg, args), init);
        },
      }),
  );
}

/**
 * Instruments a fetch method for WorkerEntrypoint (options/context already available).
 */
export function instrumentWorkerEntrypointFetch<T extends WorkerEntrypoint>(
  instance: T,
  options: CloudflareOptions,
  context: ExecutionContext,
): void {
  if (!instance.fetch) {
    return;
  }

  const original = instance.fetch.bind(instance);
  instance.fetch = new Proxy(original, {
    apply(target, thisArg, args: [Request]) {
      const [request] = args;

      if (request.method === 'OPTIONS' || request.method === 'HEAD') {
        return withUnflushedIsolationScope(() => Reflect.apply(target, thisArg, args), context);
      }

      return wrapRequestHandlerWithInit(
        { options, request, context },
        () => Reflect.apply(target, thisArg, args),
        init,
      );
    },
  });
}
