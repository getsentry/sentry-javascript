import { DurableObject } from 'cloudflare:workers';

interface Env {
  TEST_DURABLE_OBJECT: DurableObjectNamespace;
}

export class TestDurableObject extends DurableObject<Env> {
  async fetch(): Promise<Response> {
    await this.ctx.storage.put('test-key', 'test-value');
    return new Response(await this.ctx.storage.get<string>('test-key'));
  }
}

export default {
  async fetch(_request, env) {
    const response = await env.TEST_DURABLE_OBJECT.getByName('test').fetch('http://durable-object/storage');
    // Keeps the Worker span open after the Durable Object has sent its spans.
    await new Promise(resolve => setTimeout(resolve, 500));
    return response;
  },
} satisfies ExportedHandler<Env>;
