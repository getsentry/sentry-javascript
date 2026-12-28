// SOURCEMAP_MARKER_SERVICE: the uploaded source maps must lead from Nitro's output back to this file.
export default {
  fetch(): Response {
    return new Response('Hello from the service');
  },
};
