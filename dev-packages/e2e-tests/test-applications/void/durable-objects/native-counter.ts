import { DurableObject } from 'cloudflare:workers';
import { defineDurableObject } from 'void/durable';

class NativeCounter extends DurableObject {
  async increment(): Promise<number> {
    const count = ((await this.ctx.storage.get<number>('count')) ?? 0) + 1;
    await this.ctx.storage.put('count', count);
    return count;
  }

  fetch(): Response {
    return new Response('<p>Object page</p>', { headers: { 'content-type': 'text/html' } });
  }
}

export default defineDurableObject({ class: NativeCounter });
