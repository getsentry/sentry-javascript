export type StreamingGuess = {
  isStreaming: boolean;
};

/**
 * Classifies a Response as streaming or non-streaming.
 *
 * Heuristics:
 * - No body → not streaming
 * - Known streaming Content-Types → streaming (SSE, NDJSON, JSON streaming, gRPC-Web, Connect)
 * - text/plain or text/x-component without Content-Length → streaming (some AI APIs, streamed RSC)
 * - Otherwise → not streaming (conservative default, including HTML/SSR)
 *
 * We avoid probing the stream to prevent blocking on transform streams (like injectTraceMetaTags)
 * or SSR streams that may not have data ready immediately.
 */
export function classifyResponseStreaming(res: Response): StreamingGuess {
  if (!res.body) {
    return { isStreaming: false };
  }

  const contentType = res.headers.get('content-type') ?? '';
  const contentLength = res.headers.get('content-length');

  // Streaming: Known streaming content types
  // - text/event-stream: Server-Sent Events (Vercel AI SDK, real-time APIs)
  // - application/x-ndjson, application/ndjson: Newline-delimited JSON
  // - application/stream+json: JSON streaming
  // - application/grpc-web*: gRPC-Web, for unary calls too, as both use the same content type
  // - application/connect+*: Connect streaming calls. Unary calls use application/proto or application/json.
  // - text/plain (without Content-Length): Some AI APIs use this for streaming text
  // - text/x-component (without Content-Length): Streamed React Server Components payloads.
  //   Prerendered payloads are sent as one buffer with a Content-Length.
  // HTML is left out: a buffered `new Response(html)` has no Content-Length header either.
  if (
    /^text\/event-stream\b/i.test(contentType) ||
    /^application\/(x-)?ndjson\b/i.test(contentType) ||
    /^application\/stream\+json\b/i.test(contentType) ||
    /^application\/(grpc-web\b|connect\+)/i.test(contentType) ||
    (/^text\/(plain|x-component)\b/i.test(contentType) && !contentLength)
  ) {
    return { isStreaming: true };
  }

  // Default: treat as non-streaming
  return { isStreaming: false };
}
