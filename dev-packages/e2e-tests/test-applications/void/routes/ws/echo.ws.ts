import { defineWebSocket } from 'void/ws';

// A Standard Schema that accepts each JSON message, so the app needs no validation library.
const anyMessage = {
  '~standard': {
    version: 1 as const,
    vendor: 'e2e',
    validate: (value: unknown) => ({ value: value as { type: string } }),
  },
};

export default defineWebSocket({
  messages: { client: anyMessage, server: anyMessage },
  async onMessage(ctx) {
    await ctx.socket.send({ type: 'echo' });
  },
});
