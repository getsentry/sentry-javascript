import { WorkerEntrypoint } from 'cloudflare:workers';

interface Env {
  SUB_WORKER: Fetcher;
}

export default class MyWorkerEntrypoint extends WorkerEntrypoint {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/chain') {
      const response = await (this.env as Env).SUB_WORKER.fetch(new Request('http://fake-host/call-do'));
      const text = await response.text();
      return new Response(text);
    }

    return new Response('Not found', { status: 404 });
  }
}
