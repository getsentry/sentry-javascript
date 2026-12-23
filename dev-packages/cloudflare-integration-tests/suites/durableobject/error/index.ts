import { DurableObject } from 'cloudflare:workers';

interface Env {
  TEST_DURABLE_OBJECT: DurableObjectNamespace<TestDurableObject>;
}

export class TestDurableObject extends DurableObject<Env> {
  async fetch(_request: Request): Promise<Response> {
    throw new Error('Test error from Durable Object fetch handler');
  }

  async failingRpcMethod(): Promise<void> {
    throw new Error('Test error from Durable Object RPC method');
  }

  async scheduleAlarm(): Promise<void> {
    await this.ctx.storage.setAlarm(Date.now() + 100);
  }

  async alarm(): Promise<void> {
    throw new Error('Test error from Durable Object alarm handler');
  }
}

export default {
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
} satisfies ExportedHandler<Env>;
