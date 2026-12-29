import * as Sentry from '@sentry/cloudflare';
import { WorkerEntrypoint } from 'cloudflare:workers';

export class Greeter extends WorkerEntrypoint {
  fetch(): Response {
    return new Response('Hello from Greeter');
  }
}

export class Receiver extends WorkerEntrypoint {
  async call(fetcher: Fetcher): Promise<string> {
    return (await fetcher.fetch('http://greeter/')).text();
  }
}

interface CtxExports {
  Greeter(options: { props: object }): Fetcher;
  Receiver: { call(fetcher: Fetcher): Promise<string> };
}

export default class extends WorkerEntrypoint {
  async fetch(request: Request): Promise<Response> {
    if (request.method === 'HEAD') {
      Sentry.setTag('head_tag', 'from-head-request');
      return new Response(null);
    }

    if (new URL(request.url).pathname === '/ctx-exports-stub-over-rpc') {
      const { exports } = this.ctx as unknown as { exports: CtxExports };
      return new Response(await exports.Receiver.call(exports.Greeter({ props: {} })));
    }

    throw new Error('Test error from WorkerEntrypoint fetch');
  }
}
