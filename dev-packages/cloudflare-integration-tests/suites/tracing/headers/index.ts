interface Env {
  SERVER_URL: string;
}

export default {
  async fetch(_request, env, _ctx) {
    await fetch(env.SERVER_URL);
    throw new Error('Test error to capture trace headers');
  },
} satisfies ExportedHandler<Env>;
