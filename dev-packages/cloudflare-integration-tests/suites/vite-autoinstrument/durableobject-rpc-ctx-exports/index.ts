import { DurableObject } from 'cloudflare:workers';

interface Env {
  SENTRY_DSN: string;
}

interface Exports {
  Counter: DurableObjectNamespace<Counter>;
  Session: DurableObjectNamespace<Session>;
}

export class Counter extends DurableObject<Env> {
  async increment(by: number, _unused?: number): Promise<{ count: number; argumentCount: number }> {
    const count = ((await this.ctx.storage.get<number>('count')) ?? 0) + by;
    await this.ctx.storage.put('count', count);
    return { count, argumentCount: arguments.length };
  }
}

export class Session extends DurableObject<Env> {
  async recordVisit(): Promise<{ count: number; argumentCount: number }> {
    const { exports } = this.ctx as unknown as { exports: Exports };
    return exports.Counter.getByName('visits').increment(1);
  }
}

export default {
  async fetch(request: Request, _env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const { exports } = ctx as unknown as { exports: Exports };

    if (url.pathname === '/increment') {
      return Response.json(await exports.Counter.getByName('e2e').increment(1));
    }

    if (url.pathname === '/visit') {
      return Response.json(await exports.Session.getByName('e2e').recordVisit());
    }

    return new Response('Not found', { status: 404 });
  },
} satisfies ExportedHandler<Env>;
