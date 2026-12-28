import * as Sentry from '@sentry/cloudflare';
import { DurableObject } from 'cloudflare:workers';

interface Env {
  SENTRY_DSN: string;
  TEST_DURABLE_OBJECT: DurableObjectNamespace<TestDurableObjectBase>;
}

class TestDurableObjectBase extends DurableObject<Env> {
  // `wrangler dev` persists a failed alarm and retries it in the next run of the suite. That run must not throw.
  private alarmShouldThrow = false;

  public constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
  }

  async fetch(_request: Request): Promise<Response> {
    throw new Error('Test error from Durable Object fetch handler');
  }

  async failingRpcMethod(): Promise<void> {
    throw new Error('Test error from Durable Object RPC method');
  }

  async scheduleAlarm(): Promise<void> {
    this.alarmShouldThrow = true;
    await this.ctx.storage.setAlarm(Date.now() + 100);
  }

  async alarm(): Promise<void> {
    if (this.alarmShouldThrow) {
      throw new Error('Test error from Durable Object alarm handler');
    }
  }
}

export const TestDurableObject = Sentry.instrumentDurableObjectWithSentry(
  (env: Env) => ({
    dsn: env.SENTRY_DSN,
    tracesSampleRate: 1.0,
  }),
  TestDurableObjectBase,
);

export default Sentry.withSentry(
  (env: Env) => ({
    dsn: env.SENTRY_DSN,
    tracesSampleRate: 1.0,
    rpcTracePropagationBindings: ['TEST_DURABLE_OBJECT'],
  }),
  {
    async fetch(request: Request, env: Env): Promise<Response> {
      const id = env.TEST_DURABLE_OBJECT.idFromName('test');
      const stub = env.TEST_DURABLE_OBJECT.get(id);

      const url = new URL(request.url);

      if (url.pathname === '/rpc') {
        try {
          await stub.failingRpcMethod();
        } catch (error) {
          return new Response((error as Error).message);
        }
      }

      if (url.pathname === '/alarm') {
        await stub.scheduleAlarm();
        return new Response('Alarm scheduled');
      }

      return stub.fetch('http://durable-object/');
    },
  } satisfies ExportedHandler<Env>,
);
