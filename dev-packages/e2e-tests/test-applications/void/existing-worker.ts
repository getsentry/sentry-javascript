import { DurableObject } from 'cloudflare:workers';

interface Env {
  COUNTER: DurableObjectNamespace<Counter>;
}

export class Counter extends DurableObject {
  async increment(): Promise<number> {
    const count = ((await this.ctx.storage.get<number>('count')) ?? 0) + 1;
    await this.ctx.storage.put('count', count);
    return count;
  }
}

// A Worker that is older than the Void app and keeps its entry (`cloudflare.main`). It has no Sentry calls: the
// Sentry plugin wraps it at build time.
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (new URL(request.url).pathname === '/counter') {
      const stub = env.COUNTER.get(env.COUNTER.idFromName('global'));
      return Response.json({ count: await stub.increment() });
    }
    return new Response('OK');
  },
} satisfies ExportedHandler<Env>;
