import { chat } from '@tanstack/ai';
import { fakeText } from '@tanstack/ai/testing';

// Nothing here adds `tanstackAIIntegration`: the Sentry Vite plugin instruments `@tanstack/ai` at build
// time, and the SDK adds the integration by default, the way it does in an app built with the plugin.
export default {
  async fetch() {
    const adapter = fakeText({ model: 'fake-model' });
    adapter.setResponses([{ text: 'Hello!' }]);

    const text = await chat({
      adapter,
      threadId: 'thread-cloudflare',
      messages: [{ role: 'user', content: 'Hi' }],
      stream: false,
    });

    return Response.json({ text });
  },
} satisfies ExportedHandler;
