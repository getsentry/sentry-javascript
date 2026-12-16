import * as SentryCore from '@sentry/core';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { eveInstrumentation } from '../src/eve';

describe('eveInstrumentation', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('exposes a setup, the conversation id events and the eve content events', () => {
    const provider = eveInstrumentation();

    expect(typeof provider.setup).toBe('function');
    expect(typeof provider.flush).toBe('function');
    expect(Object.keys(provider.events).sort()).toEqual([
      'call.requested',
      'call.settled',
      'decision.settled',
      'decision.started',
      'model.call.settled',
      'model.call.started',
      'model.started',
      'step.attempt.started',
      'turn.started',
    ]);
  });

  test('sets the session id as the conversation id from turn.started (event.sessionId)', () => {
    const setConversationId = vi.spyOn(SentryCore, 'setConversationId').mockImplementation(() => undefined);

    eveInstrumentation().events['turn.started']({ sessionId: 'sess_abc' });

    expect(setConversationId).toHaveBeenCalledWith('sess_abc');
  });

  test('sets it from step.attempt.started (event.scope.sessionId) too', () => {
    const setConversationId = vi.spyOn(SentryCore, 'setConversationId').mockImplementation(() => undefined);

    eveInstrumentation().events['step.attempt.started']({ scope: { sessionId: 'sess_resumed' } });

    expect(setConversationId).toHaveBeenCalledWith('sess_resumed');
  });

  test('sets it from model.started (event.scope.sessionId), which replaced step.attempt.started in eve 0.84', () => {
    const setConversationId = vi.spyOn(SentryCore, 'setConversationId').mockImplementation(() => undefined);

    eveInstrumentation().events['model.started']({ scope: { sessionId: 'sess_model' } });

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
