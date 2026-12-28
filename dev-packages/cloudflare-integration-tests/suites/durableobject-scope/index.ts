import * as Sentry from '@sentry/cloudflare';
import { DurableObject } from 'cloudflare:workers';

interface Env {
  SENTRY_DSN: string;
  SCOPE_DO: DurableObjectNamespace;
  PLAIN_RPC_DO: DurableObjectNamespace<PlainRpcDurableObjectBase>;
  SELF: Fetcher;
}

class ScopeDurableObjectBase extends DurableObject<Env> {
  /**
   * `setTag`/`setUser` write to the isolation scope, which a Durable Object keeps across
   * invocations. Only the seeding invocation writes, so whatever a later invocation reports it
   * must have inherited from a scope the two shared.
   */
  async scopeCheck(seed: boolean): Promise<string> {
    if (seed) {
      Sentry.setTag('seeded_tag', 'from-seeding-invocation');
      Sentry.setUser({ id: 'user-from-seeding-invocation' });
    }

    Sentry.captureException(new Error(seed ? 'Scope seed' : 'Scope probe'));

    return 'ok';
  }

  /**
   * A direct method call on the same Durable Object is part of the calling invocation, so it
   * must see — and be able to extend — the same isolation scope. Only the outer method captures:
   * if the nested call ran in its own scope, the outer event would miss `inner_tag` and the user.
   */
  async nestedScopeCheck(): Promise<string> {
    Sentry.setTag('outer_tag', 'from-outer-method');

    await this.innerScopeHelper();

    Sentry.captureException(new Error('Nested outer'));

    return 'ok';
  }

  async innerScopeHelper(): Promise<void> {
    Sentry.setTag('inner_tag', 'from-inner-method');
    Sentry.setUser({ id: 'user-from-inner-method' });
  }

  /**
   * Same as `nestedScopeCheck`, but the nested call lands on `fetch` — an instrumented handler that
   * opens an isolation scope of its own. Reaching it from inside another invocation must not fork
   * again, or the nested handler would not see what the calling method set.
   *
   * The capture happens inside the nested call rather than after it: the nested handler tears its
   * client down on the way out, so a capture in the calling method would have no transport left.
   */
  async reentrantScopeCheck(): Promise<string> {
    Sentry.setTag('reentrant_outer_tag', 'from-rpc-method');
    Sentry.setUser({ id: 'user-from-rpc-method' });

    await this.fetch(new Request('https://durable-object.invalid/inner'));

    return 'ok';
  }

  async fetch(_request: Request): Promise<Response> {
    Sentry.setTag('fetch_tag', 'from-nested-fetch');
    Sentry.captureException(new Error('Reentrant inner'));

    // Deliberately bodyless. A `text/plain` body without a `content-length` is classified as
    // streaming, and nothing here ever reads the nested response, so the span would stay open and
    // hold up the flush.
    return new Response(null, { status: 204 });
  }
}

export const ScopeDurableObject = Sentry.instrumentDurableObjectWithSentry(
  (env: Env) => ({
    dsn: env.SENTRY_DSN,
    enableRpcTracePropagation: true,
    tracesSampleRate: 1,
  }),
  ScopeDurableObjectBase,
);

class PlainRpcDurableObjectBase extends DurableObject<Env> {
  async captureInRpc(): Promise<string> {
    Sentry.captureException(new Error('Captured in plain RPC method'));

    return 'ok';
  }
}

// Without `enableRpcTracePropagation`, the SDK does not wrap the RPC methods.
export const PlainRpcDurableObject = Sentry.instrumentDurableObjectWithSentry(
  (env: Env) => ({ dsn: env.SENTRY_DSN }),
  PlainRpcDurableObjectBase,
);

let overlappingClient: ReturnType<typeof Sentry.getClient>;

export default Sentry.withSentry(
  (env: Env) => ({
    dsn: env.SENTRY_DSN,
    tracesSampleRate: 1,
    rpcTracePropagationBindings: ['SCOPE_DO'],
  }),
  {
    async fetch(request, env) {
      const url = new URL(request.url);

      if (url.pathname === '/scope') {
        // Always the same instance, so both invocations land on the same Durable Object.
        const stub = env.SCOPE_DO.get(env.SCOPE_DO.idFromName('scope-do')) as DurableObjectStub<ScopeDurableObjectBase>;

        return new Response(await stub.scopeCheck(url.searchParams.get('seed') === '1'));
      }

      if (url.pathname === '/nested') {
        const stub = env.SCOPE_DO.get(env.SCOPE_DO.idFromName('scope-do')) as DurableObjectStub<ScopeDurableObjectBase>;

        return new Response(await stub.nestedScopeCheck());
      }

      if (url.pathname === '/reentrant') {
        const stub = env.SCOPE_DO.get(env.SCOPE_DO.idFromName('scope-do')) as DurableObjectStub<ScopeDurableObjectBase>;

        return new Response(await stub.reentrantScopeCheck());
      }

      if (url.pathname === '/new-instance') {
        Sentry.setTag('worker_tag', 'from-worker');

        // A new instance, so the instrumented constructor runs while this request is still pending.
        const stub = env.SCOPE_DO.get(env.SCOPE_DO.newUniqueId()) as DurableObjectStub<ScopeDurableObjectBase>;
        await stub.fetch('https://durable-object.invalid/inner');

        Sentry.captureException(new Error('Worker after new instance'));

        return new Response('ok');
      }

      if (url.pathname === '/plain-rpc') {
        const stub = env.PLAIN_RPC_DO.get(env.PLAIN_RPC_DO.newUniqueId());

        return new Response(await stub.captureInRpc());
      }

      if (url.pathname === '/slow-body') {
        const { readable, writable } = new IdentityTransformStream();
        const writer = writable.getWriter();
        const slowRequest = env.SELF.fetch('https://self.invalid/capture-post', {
          method: 'POST',
          headers: { 'content-type': 'text/plain' },
          body: readable,
        });

        // Resolves when the SDK reads the chunk, so the POST request is now waiting for the rest of its body.
        await writer.write(new TextEncoder().encode('first '));
        await env.SELF.fetch('https://self.invalid/overlapping');
        // The other request disposes its client only after its response.
        while (overlappingClient?.getTransport()) {
          await scheduler.wait(10);
        }
        await writer.write(new TextEncoder().encode('second'));
        await writer.close();

        return slowRequest;
      }

      if (url.pathname === '/overlapping') {
        overlappingClient = Sentry.getClient();

        return new Response('ok');
      }

      if (url.pathname === '/capture-post') {
        Sentry.captureException(new Error('Captured after slow body'));

        return new Response('ok');
      }

      return new Response('Hello World!');
    },
  } satisfies ExportedHandler<Env>,
);
