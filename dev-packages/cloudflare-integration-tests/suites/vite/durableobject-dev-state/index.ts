import { DurableObject } from 'cloudflare:workers';

interface Env {
  SENTRY_DSN: string;
  ROOM: DurableObjectNamespace<Room>;
}

export class Room extends DurableObject<Env> {
  private _messages = 0;

  public constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // The storage spans end outside an invocation.
    void ctx.blockConcurrencyWhile(async () => {
      await ctx.storage.put('opened', (await ctx.storage.get<number>('opened')) ?? Date.now());
    });
  }

  public async addMessage(): Promise<number> {
    await new Promise(resolve => setTimeout(resolve, 10));
    return ++this._messages;
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const room = new URL(request.url).pathname.slice(1);
    return Response.json(await env.ROOM.get(env.ROOM.idFromName(room)).addMessage());
  },
} satisfies ExportedHandler<Env>;
