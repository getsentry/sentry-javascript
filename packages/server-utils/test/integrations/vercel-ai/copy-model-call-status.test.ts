import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  getMainCarrier,
  setCurrentClient,
  SPAN_STATUS_ERROR,
  SPAN_STATUS_OK,
  spanToJSON,
  startInactiveSpan,
} from '@sentry/core';
import { copyModelCallStatus } from '../../../src/integrations/vercel-ai/vercel-ai-dc-subscriber';
import { getDefaultTestClientOptions, TestClient } from '../../mocks/client';

describe('copyModelCallStatus', () => {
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

  it('fails the operation when the model call failed', () => {
    const operation = startInactiveSpan({ name: 'streamText' });
    const modelCall = startInactiveSpan({ name: 'doStream' });
    modelCall.setStatus({ code: SPAN_STATUS_ERROR, message: 'internal_error' });

    copyModelCallStatus(modelCall, operation);

    expect(spanToJSON(operation).status).toBe('error');
    expect(spanToJSON(operation).attributes?.['sentry.status.message']).toBe('internal_error');
  });

  it('clears an earlier failure when a later model call is clean', () => {
    const operation = startInactiveSpan({ name: 'streamText' });
    operation.setStatus({ code: SPAN_STATUS_ERROR, message: 'internal_error' });
    const modelCall = startInactiveSpan({ name: 'doStream' });

    copyModelCallStatus(modelCall, operation);

    expect(spanToJSON(operation).status).toBe('ok');
  });

  it('leaves an ended operation untouched', () => {
    const operation = startInactiveSpan({ name: 'streamText' });
    operation.setStatus({ code: SPAN_STATUS_OK });
    operation.end();
    const modelCall = startInactiveSpan({ name: 'doStream' });
    modelCall.setStatus({ code: SPAN_STATUS_ERROR, message: 'internal_error' });

    copyModelCallStatus(modelCall, operation);

    expect(spanToJSON(operation).status).toBe('ok');
  });
});
