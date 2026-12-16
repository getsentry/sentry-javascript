import { expect } from '@playwright/test';
import { createRequire } from 'node:module';

const { version: eveVersion } = createRequire(import.meta.url)('eve/package.json') as { version: string };

/** The `node-eve (0.x)` variant installs eve 0.x, which ignores the trace policy. */
export const IS_EVE_0X = eveVersion.startsWith('0.');

const [eveMajor = 0, eveMinor = 0] = eveVersion.split('.').map(Number);

/** eve reports its own `decide()` calls to instrumentation providers from 1.15. */
export const HAS_EVE_DECISION_EVENTS = eveMajor > 1 || (eveMajor === 1 && eveMinor >= 15);

/**
 * Drive one agent turn through eve's default HTTP channel and wait for it to
 * settle, so the agent has finished before we assert. Its spans may still be
 * buffered; wait for them with `collectStreamedSpans`. eve runs the turn in a durable workflow, so the POST only needs to be
 * accepted; we drain the event stream to know when the turn is done.
 *
 * Returns the eve session id, which the SDK also records as `gen_ai.conversation.id` on the turn's
 * AI spans (see `agent/hooks/sentry.ts`), so a test can assert the two match.
 */
export async function runAgentTurn(baseURL: string, message: string): Promise<string> {
  const createRes = await fetch(`${baseURL}/eve/v1/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message }),
  });
  expect(createRes.status).toBe(202);
  const { sessionId } = (await createRes.json()) as { sessionId: string };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25_000);
  try {
    const streamRes = await fetch(`${baseURL}/eve/v1/session/${sessionId}/stream`, {
      signal: controller.signal,
    });
    const reader = streamRes.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      // eve >= 0.84 settles each request with `delivery.settled`; older versions end on `session.waiting` / `turn.failed`
      if (
        buffer.includes('"type":"delivery.settled"') ||
        buffer.includes('"type":"session.waiting"') ||
        buffer.includes('"type":"turn.failed"')
      ) {
        break;
      }
    }
    await reader.cancel().catch(() => {});
  } finally {
    clearTimeout(timer);
  }

  return sessionId;
}
