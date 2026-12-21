import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers';

interface Env {
  SENTRY_DSN: string;
}

interface CtxExports {
  Counter: DurableObjectNamespace<Counter>;
  Greeter: Service<Greeter>;
}

export class Greeter extends WorkerEntrypoint<Env> {
  async greet(name: string, _unused?: number): Promise<{ greeting: string; argumentCount: number }> {
    return { greeting: `hello ${name}`, argumentCount: arguments.length };
  }
}

export class Counter extends DurableObject<Env> {
  async increment(by: number, _unused?: number): Promise<{ count: number; argumentCount: number }> {
    const count = ((await this.ctx.storage.get<number>('count')) ?? 0) + by;
    await this.ctx.storage.put('count', count);
    return { count, argumentCount: arguments.length };
  }
}

export default {
  async fetch(request: Request, _env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    const exports = (ctx as unknown as { exports: CtxExports }).exports;

    if (url.pathname === '/increment') {
      return Response.json(await exports.Counter.getByName('e2e').increment(1));
    }

    if (url.pathname === '/greet') {
      return Response.json(await exports.Greeter.greet('docs'));
    }

    return new Response('Not found', { status: 404 });
  },
} satisfies ExportedHandler<Env>;
