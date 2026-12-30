interface Env {
  ANOTHER_WORKER: Fetcher;
}

export default {
  async fetch(request, env) {
    const response = await env.ANOTHER_WORKER.fetch(new Request('http://fake-host/hello'));
    const text = await response.text();
    return new Response(text);
  },
} satisfies ExportedHandler<Env>;
