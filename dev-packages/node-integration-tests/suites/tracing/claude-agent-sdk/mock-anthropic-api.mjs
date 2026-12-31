import { createServer } from 'node:http';
import { anthropicMessage, anthropicMessageStream } from '@sentry-internal/node-integration-tests';

// How the general-purpose subagent's system prompt starts, on every CLI version under test.
const SUBAGENT_PROMPT = 'You are an agent for Claude Code';

/**
 * A mock Anthropic Messages API for the real Claude Code CLI, scripted per conversation.
 *
 * Each `POST /v1/messages` gets the next turn of its conversation: `main`, or `subagent` when a
 * subagent made it (newer CLIs send `x-claude-code-agent-id`; 0.2.x only differs in the system
 * prompt). Anything else, including a request past the end of a script, is answered with a 400 and
 * logged in `requests` as `unexpected ...`, so a new CLI side request fails the test.
 *
 * A turn is `{ id, content, usage, stall, before, error }`: `content` is a string or Anthropic content
 * blocks, `usage` the Anthropic usage. `stall: true` answers with the SSE headers only and then hangs
 * until the client gives up. `before()` is awaited before the response starts. `error: true` answers
 * with a 400.
 *
 * Plain `node:http`, not Express: the SDK installs Express 5 in the tmp dir, and its CommonJS
 * dependencies `require()` an ES module that Deno 2.8 cannot load.
 */
export async function startMockAnthropicApi(script) {
  const requests = [];
  const served = { main: 0, subagent: 0 };
  const waiters = [];
  const stalled = new Set();

  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.method !== 'POST' || path !== '/v1/messages') {
      requests.push(`unexpected ${req.method} ${path}`);
      sendError(res);
      return;
    }
    const request = JSON.parse(body);
    // `setModel()` on newer CLIs checks the model with a non-streaming call.
    if (!request.stream) {
      requests.push(`check ${request.model}`);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify(
          anthropicMessage(request.model, {
            id: 'msg_check',
            content: 'ok',
            usage: { input_tokens: 1, output_tokens: 1 },
          }),
        ),
      );
      return;
    }
    const system = Array.isArray(request.system) ? request.system.map(block => block.text).join('\n') : '';
    const conversation =
      req.headers['x-claude-code-agent-id'] || system.includes(SUBAGENT_PROMPT) ? 'subagent' : 'main';
    const turn = script[conversation]?.[served[conversation]];
    if (!turn) {
      requests.push(`unexpected ${conversation} request ${served[conversation] + 1}`);
      sendError(res);
      return;
    }
    // An error turn stays, since newer CLIs retry it.
    if (!turn.error) served[conversation]++;
    requests.push(`${conversation} ${turn.id}`);
    for (const waiter of waiters.slice()) {
      if (served[waiter.conversation] >= waiter.count) {
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve();
      }
    }
    await turn.before?.();
    if (turn.error) {
      sendError(res);
      return;
    }
    streamMessage(res, request.model, turn);
    if (turn.stall) stalled.add(res);
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    /** Resolves once `conversation` has made `count` requests. */
    requested: (conversation, count) =>
      served[conversation] >= count
        ? Promise.resolve()
        : new Promise(resolve => waiters.push({ conversation, count, resolve })),
    close: () => {
      for (const res of stalled) res.destroy();
      server.close();
    },
  };
}

function sendError(res) {
  res.writeHead(400, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'Mock error' } }));
}

function streamMessage(res, model, { id, content, usage, stall }) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  if (stall) return;
  const events = anthropicMessageStream(model, { id, content, usage });
  // The real API sends the cache counts and a placeholder output count here.
  events[0].message.usage = { ...usage, output_tokens: 1 };
  for (const event of events) {
    res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  }
  res.end();
}
