import { DurableObject } from 'cloudflare:workers';

interface Env {
  TEST_DURABLE_OBJECT: DurableObjectNamespace;
}

export class TestDurableObject extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    if (new URL(request.url).pathname === '/set-alarm') {
      await this.ctx.storage.setAlarm(Date.now() + 100);
      return new Response('Alarm scheduled');
    }

    await this.ctx.storage.put('test-key', 'test-value');
    return new Response('Stored');
  }

  async alarm(): Promise<void> {}
}

export default {
  async fetch(request, env) {
    return env.TEST_DURABLE_OBJECT.getByName('test').fetch(request);
  },
} satisfies ExportedHandler<Env>;
