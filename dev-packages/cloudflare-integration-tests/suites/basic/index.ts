export default {
  async fetch(_request, _env, _ctx) {
    throw new Error('This is a test error from the Cloudflare integration tests');
  },
} satisfies ExportedHandler;
