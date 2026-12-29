import { expect, it } from 'vitest';
import { createRunner } from '../../../runner';

const ROOMS = 50;
const MESSAGES_PER_ROOM = 20;

it('keeps the in-memory state of Durable Objects that handle calls at the same time in `vite dev`', async ({
  signal,
}) => {
  const runner = createRunner(__dirname).withViteDev().start(signal);
  const runId = crypto.randomUUID();

  const counts = await Promise.all(
    Array.from({ length: ROOMS }, async (_, room) => {
      let count: number | undefined;
      for (let message = 0; message < MESSAGES_PER_ROOM; message++) {
        count = await runner.makeRequest<number>('get', `/${runId}-${room}`);
      }
      return count;
    }),
  );

  expect(counts).toEqual(Array.from({ length: ROOMS }, () => MESSAGES_PER_ROOM));
});
