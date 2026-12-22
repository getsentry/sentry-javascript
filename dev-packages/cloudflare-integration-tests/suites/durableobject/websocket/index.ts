import { DurableObject } from 'cloudflare:workers';

interface Env {
  TEST_DURABLE_OBJECT: DurableObjectNamespace;
}

export class TestDurableObject extends DurableObject<Env> {
  async fetch(): Promise<Response> {
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    if (message === 'throw') {
      throw new Error('Test error from webSocketMessage');
    }
    ws.serializeAttachment({ throwOnClose: true });
  }

  webSocketClose(ws: WebSocket): void {
    if ((ws.deserializeAttachment() as { throwOnClose?: boolean } | null)?.throwOnClose) {
      throw new Error('Test error from webSocketClose');
    }
  }
}

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname === '/ws') {
      return env.TEST_DURABLE_OBJECT.getByName('test').fetch(request);
    }

    return new Response('ok');
  },
} satisfies ExportedHandler<Env>;
