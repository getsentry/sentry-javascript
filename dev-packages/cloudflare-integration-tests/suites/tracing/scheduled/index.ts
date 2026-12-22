export default {
  async fetch(_request, _env, _ctx) {
    return new Response('OK');
  },
  async scheduled(controller, _env, _ctx) {
    if (controller.cron === '0 0 * * *') {
      throw new Error('Test error from scheduled handler');
    }

    // Successful scheduled handler - just does some work
    await new Promise(resolve => setTimeout(resolve, 10));
  },
} satisfies ExportedHandler;
