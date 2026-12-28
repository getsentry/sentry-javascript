import type { EmailMessage } from '@cloudflare/workers-types';
import type { AnyExportedHandler } from '../../types';
import type { env as cloudflareEnv } from 'cloudflare:workers';
import {
  SENTRY_SEGMENT_NAME_SOURCE,
  CODE_FUNCTION_NAME,
  SENTRY_OP,
  FAAS_TRIGGER,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { FUNCTION } from '@sentry/conventions/op';
import { captureException, startSpan, withIsolationScope } from '@sentry/core';
import type { CloudflareOptions } from '../../client';
import { flushAndDispose } from '../../flush';
import { ensureInstrumented } from '../../instrument';
import { getFinalOptions } from '../../options';
import { addCloudResourceContext } from '../../scope-utils';
import { init } from '../../sdk';
import { continueCloudflareTrace } from '../../utils/cloudflareTrace';
import { instrumentContext } from '../../utils/instrumentContext';
import { setInvocationState } from '../../utils/invocationContext';
import type { UncheckedMethod } from '../../wrapMethodWithSentry';
import { instrumentEnv } from './instrumentEnv';

/**
 * Core email handler logic - wraps execution with Sentry instrumentation.
 */
function wrapEmailHandler(
  emailMessage: EmailMessage,
  options: CloudflareOptions,
  context: ExecutionContext,
  fn: () => unknown,
): unknown {
  return withIsolationScope(isolationScope => {
    const waitUntil = context.waitUntil.bind(context);

    setInvocationState(isolationScope, { ctx: context });

    const client = init({ ...options, ctx: context });
    isolationScope.setClient(client);

    addCloudResourceContext(isolationScope);
    continueCloudflareTrace(context);

    return startSpan(
      {
        name: 'email',
        attributes: {
          [SENTRY_OP]: FUNCTION,
          [CODE_FUNCTION_NAME]: 'email',
          [FAAS_TRIGGER]: 'email',
          [SENTRY_ORIGIN]: 'auto.faas.cloudflare.email',
          [SENTRY_SEGMENT_NAME_SOURCE]: 'task',
        },
      },
      async () => {
        try {
          return await fn();
        } catch (e) {
          captureException(e, { mechanism: { handled: false, type: 'auto.faas.cloudflare.email' } });
          throw e;
        } finally {
          waitUntil(flushAndDispose(client));
        }
      },
    );
  });
}

/**
 * Instruments an email handler for ExportedHandler (env/ctx come from args).
 */
export function instrumentExportedHandlerEmail<T extends AnyExportedHandler>(
  handler: T,
  optionsCallback: (env: typeof cloudflareEnv) => CloudflareOptions | undefined,
): void {
  if (!('email' in handler) || typeof handler.email !== 'function') {
    return;
  }

  handler.email = ensureInstrumented(
    handler.email,
    original =>
      new Proxy(original, {
        apply(target, thisArg, args: Parameters<NonNullable<T['email']>>) {
          const [emailMessage, env, ctx] = args;
          const options = getFinalOptions(optionsCallback(env), env);
          const context = instrumentContext(ctx, options);
          args[1] = instrumentEnv(env, options, ctx);
          args[2] = context;

          return wrapEmailHandler(emailMessage, options, context, () => target.apply(thisArg, args));
        },
      }),
  );
}

/**
 * Wraps the email method of a WorkerEntrypoint (options/context already available).
 */
export function wrapWorkerEntrypointEmail(
  email: UncheckedMethod,
  options: CloudflareOptions,
  context: ExecutionContext,
): UncheckedMethod {
  return new Proxy(email, {
    apply(target, thisArg, args: [EmailMessage]) {
      const [emailMessage] = args;

      return wrapEmailHandler(emailMessage, options, context, () => Reflect.apply(target, thisArg, args));
    },
  });
}
