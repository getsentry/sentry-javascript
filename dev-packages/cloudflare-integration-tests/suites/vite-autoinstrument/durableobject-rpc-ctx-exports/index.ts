import { DurableObject } from 'cloudflare:workers';

interface Env {
  SENTRY_DSN: string;
}

// The Worker reaches the Durable Object through `ctx.exports`, not through its `env` binding. Nothing is
// wrapped manually, the Vite plugin wraps both exports and enables RPC trace propagation for `Counter`.
export class Counter extends DurableObject<Env> {
  // An uninstrumented receiver would see Sentry's RPC metadata in the trailing optional parameter.
  async increment(by: number, _unused?: number): Promise<{ count: number; argumentCount: number }> {
    const count = ((await this.ctx.storage.get<number>('count')) ?? 0) + by;
    await this.ctx.storage.put('count', count);
    return { count, argumentCount: arguments.length };
  }
}

export default {
  async fetch(request: Request, _env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/increment') {
      const namespace = (ctx as unknown as { exports: { Counter: DurableObjectNamespace<Counter> } }).exports.Counter;
      return Response.json(await namespace.getByName('e2e').increment(1));
    }

    return new Response('Not found', { status: 404 });
  },
} satisfies ExportedHandler<Env>;
