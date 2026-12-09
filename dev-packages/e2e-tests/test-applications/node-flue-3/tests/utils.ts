import { expect } from '@playwright/test';

/**
 * An instance id nothing has used yet. `runAgentTurn` returns the reply of its own submission, but a
 * fresh instance also keeps each test in a conversation of its own.
 */
export function newInstanceId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Send one message to an agent instance over Flue's agent router and wait for its reply.
 *
 * `POST /:id` only admits the message: it returns `202` with the submission id and the run starts
 * after. Returning there would let one test's run still emit spans while the next test waits for
 * spans of its own.
 */
export async function runAgentTurn(baseURL: string, agent: string, instanceId: string, message: string): Promise<void> {
  const url = `${baseURL}/agents/${agent}/${instanceId}`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message }),
  });
  expect(res.status).toBe(202);
  const { submissionId } = (await res.json()) as { submissionId: number };

  const reply = await fetch(`${url}/submissions/${submissionId}?wait=60`);
  expect(((await reply.json()) as { status?: string }).status).toBe('done');
}
