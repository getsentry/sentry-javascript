import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MaybeWeakRef, Span } from '@sentry/core';
import { derefWeakRef, getMainCarrier, makeWeakRef, setCurrentClient, withActiveSpan } from '@sentry/core';
import { createSpanFromMessage } from '../../../src/integrations/vercel-ai/vercel-ai-dc-subscriber';
import { getDefaultTestClientOptions, TestClient } from '../../mocks/client';

// Own file on purpose: a test that keeps ended spans would keep the spans this test needs to see collected.

function collectGarbage(): void {
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as () => void;
  setFlagsFromString('--no-expose-gc');
  gc();
  gc();
}

describe('Vercel AI cancelled stream retention', () => {
  beforeEach(() => {
    getMainCarrier().__SENTRY__ = undefined;
    const client = new TestClient(
      getDefaultTestClientOptions({ dsn: 'https://public@dsn.ingest.sentry.io/1337', tracesSampleRate: 1 }),
    );
    setCurrentClient(client);
    client.init();
  });

  afterEach(() => {
    getMainCarrier().__SENTRY__ = undefined;
  });

  // On a consumer cancel, `ai` 7 publishes no `asyncEnd` or `error` for the `streamText` operation,
  // so neither span ever ends.
  it('does not keep the spans of a streamText operation that never settles alive', async () => {
    let operation: MaybeWeakRef<Span> | undefined;
    let modelCall: MaybeWeakRef<Span> | undefined;
    (() => {
      const operationSpan = createSpanFromMessage(
        {
          type: 'streamText',
          event: {
            callId: 'call-cancelled',
            operationId: 'ai.streamText',
            prompt: 'Summarize the quarterly report',
            tools: [{ name: 'getWeather', description: 'Weather for a city' }],
          },
        },
        {},
      )!;
      const modelCallSpan = withActiveSpan(operationSpan, () =>
        createSpanFromMessage(
          { type: 'languageModelCall', event: { callId: 'call-cancelled', modelId: 'gpt-4o-mini' } },
          {},
        ),
      )!;
      operation = makeWeakRef(operationSpan);
      modelCall = makeWeakRef(modelCallSpan);
    })();

    // A WeakRef is never cleared in the job that created it.
    await new Promise(resolve => setTimeout(resolve, 0));
    collectGarbage();

    expect(derefWeakRef(operation)).toBeUndefined();
    expect(derefWeakRef(modelCall)).toBeUndefined();
  });
});
