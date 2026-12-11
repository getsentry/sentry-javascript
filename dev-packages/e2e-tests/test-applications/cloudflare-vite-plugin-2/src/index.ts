import { DurableObject } from 'cloudflare:workers';

export class Counter extends DurableObject<Env> {
  async fetch(): Promise<Response> {
    const count = ((await this.ctx.storage.get<number>('count')) ?? 0) + 1;
    await this.ctx.storage.put('count', count);
    return Response.json({ count });
  }
}

export default {
  async fetch(request, _env, ctx): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/counter') {
      return ctx.exports.Counter.getByName('e2e').fetch(request);
    }

    if (url.pathname === '/error') {
      throw new Error('Error in a cloudflare.config.ts Worker');
    }

    return new Response('ok');
  },
} satisfies ExportedHandler<Env>;
