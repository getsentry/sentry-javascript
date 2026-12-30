import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers';

interface Env {
  MY_DURABLE_OBJECT: DurableObjectNamespace<MyDurableObject>;
}

export class MyDurableObject extends DurableObject<Env> {
  async sayHello(name: string): Promise<string> {
    return `Hello, ${name}!`;
  }

  async multiply(a: number, b: number): Promise<number> {
    return a * b;
  }
}

export default class MyWorkerEntrypoint extends WorkerEntrypoint {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const id = (this.env as Env).MY_DURABLE_OBJECT.idFromName('test');
    const stub = (this.env as Env).MY_DURABLE_OBJECT.get(id);

    if (url.pathname === '/rpc/hello') {
      const result = await stub.sayHello('World');
      return new Response(result);
    }

    if (url.pathname === '/rpc/multiply') {
      const result = await stub.multiply(6, 7);
      return new Response(String(result));
    }

    return new Response('Not found', { status: 404 });
  }
}
