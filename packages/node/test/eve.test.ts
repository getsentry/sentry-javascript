import * as SentryCore from '@sentry/core';
import * as SentryCoreServer from '@sentry/core/server';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { eveInstrumentation } from '../src/eve';

describe('eveInstrumentation', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('exposes a setup and the events it builds spans and conversation ids from', () => {
    const provider = eveInstrumentation();

    expect(typeof provider.setup).toBe('function');
    expect(Object.keys(provider.events).sort()).toEqual([
      'call.requested',
      'call.settled',
      'decision.settled',
      'decision.started',
      'delivery.consumed',
      'model.call.settled',
      'model.call.started',
      'model.retried',
      'model.settled',
      'model.started',
      'session.started',
      'step.attempt.started',
      'turn.started',
    ]);
  });

  describe('flush', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    test("flushes on Vercel's Node runtime, which flushIfServerless leaves to the SDK's exit hooks", async () => {
      vi.stubEnv('VERCEL', '1');
      const flushIfServerless = vi.spyOn(SentryCoreServer, 'flushIfServerless').mockResolvedValue();
      const flush = vi.spyOn(SentryCore, 'flush').mockResolvedValue(true);

      await eveInstrumentation().flush();

      expect(flush).toHaveBeenCalledWith(2000);
      expect(flushIfServerless).not.toHaveBeenCalled();
    });

    test('flushes through flushIfServerless elsewhere', async () => {
      vi.stubEnv('VERCEL', '');
      const flushIfServerless = vi.spyOn(SentryCoreServer, 'flushIfServerless').mockResolvedValue();
      const flush = vi.spyOn(SentryCore, 'flush').mockResolvedValue(true);

      await eveInstrumentation().flush();

      expect(flushIfServerless).toHaveBeenCalledTimes(1);
      expect(flush).not.toHaveBeenCalled();
    });
  });

  test('sets the session id as the conversation id from turn.started (event.sessionId)', () => {
    const setConversationId = vi.spyOn(SentryCore, 'setConversationId').mockImplementation(() => undefined);

    eveInstrumentation().events['turn.started']({ sessionId: 'sess_abc' });

    expect(setConversationId).toHaveBeenCalledWith('sess_abc');
  });

  test('sets it from delivery.consumed, the first event of a request that resumes a turn', () => {
    const setConversationId = vi.spyOn(SentryCore, 'setConversationId').mockImplementation(() => undefined);

    eveInstrumentation().events['delivery.consumed']({ sessionId: 'sess_delivery' });

    expect(setConversationId).toHaveBeenCalledWith('sess_delivery');
  });

  test('sets it from step.attempt.started (event.scope.sessionId) too', () => {
    const setConversationId = vi.spyOn(SentryCore, 'setConversationId').mockImplementation(() => undefined);

    eveInstrumentation().events['step.attempt.started']({ scope: { sessionId: 'sess_resumed' } });

    expect(setConversationId).toHaveBeenCalledWith('sess_resumed');
  });

  test('sets it from model.started (event.scope.sessionId), which replaced step.attempt.started in eve 0.84', () => {
    const setConversationId = vi.spyOn(SentryCore, 'setConversationId').mockImplementation(() => undefined);

    eveInstrumentation().events['model.started']({ scope: { sessionId: 'sess_model', runId: 'run_0', attempt: 0 } });

    expect(setConversationId).toHaveBeenCalledWith('sess_model');
  });

  test('honors a custom getConversationId', () => {
    const setConversationId = vi.spyOn(SentryCore, 'setConversationId').mockImplementation(() => undefined);

    eveInstrumentation({ getConversationId: context => `conv-${context.session.id}` }).events['turn.started']({
      sessionId: 'xyz',
    });

    expect(setConversationId).toHaveBeenCalledWith('conv-xyz');
  });
});
