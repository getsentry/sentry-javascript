import { DurableObject } from 'cloudflare:workers';

interface Env {
  COUNTERS: DurableObjectNamespace<Counter>;
  E2E_TEST_DSN: string;
}

export class Counter extends DurableObject<Env> {
  async increment(): Promise<number> {
    const count = ((await this.ctx.storage.get<number>('count')) ?? 0) + 1;
    await this.ctx.storage.put('count', count);
    return count;
  }
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/counter') {
      return Response.json({ count: await env.COUNTERS.getByName('e2e').increment() });
    }

    return new Response('ok');
  },
} satisfies ExportedHandler<Env>;
