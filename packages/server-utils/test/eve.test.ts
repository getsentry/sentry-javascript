import * as SentryCore from '@sentry/core';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { eveConversationHook, eveIntegration, eveTracePolicy } from '../src/eve';
import { isEveGenAiRecordingDefault } from '../src/integrations/vercel-ai/gen-ai-recording-mode';
import { setupEveSpans } from '../src/ai/eve';
import { vercelAIIntegration } from '../src/integrations/vercel-ai';
import { getDefaultTestClientOptions, TestClient } from './mocks/client';

describe('eveConversationHook', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('subscribes to turn.started and step.started', () => {
    const { events } = eveConversationHook();

    expect(Object.keys(events).sort()).toEqual(['step.started', 'turn.started']);
  });

  test('sets the session id as the conversation id on turn.started', () => {
    const setConversationId = vi.spyOn(SentryCore, 'setConversationId').mockImplementation(() => undefined);

    eveConversationHook().events['turn.started'](undefined, { session: { id: 'sess_abc' } });

    expect(setConversationId).toHaveBeenCalledWith('sess_abc');
  });

  test('sets it on step.started too, so model calls after a parked-turn resume are covered', () => {
    const setConversationId = vi.spyOn(SentryCore, 'setConversationId').mockImplementation(() => undefined);

    eveConversationHook().events['step.started'](undefined, { session: { id: 'sess_resumed' } });

    expect(setConversationId).toHaveBeenCalledWith('sess_resumed');
  });

  test('honors a custom getConversationId', () => {
    const setConversationId = vi.spyOn(SentryCore, 'setConversationId').mockImplementation(() => undefined);

    eveConversationHook({ getConversationId: context => `conv-${context.session.id}` }).events['turn.started'](
      undefined,
      { session: { id: 'xyz' } },
    );

    expect(setConversationId).toHaveBeenCalledWith('conv-xyz');
  });

  test.each([
    ['undefined', undefined],
    ['null', null],
  ])('unsets the conversation id when the resolver returns %s', (_label, returnValue) => {
    const setConversationId = vi.spyOn(SentryCore, 'setConversationId').mockImplementation(() => undefined);

    eveConversationHook({ getConversationId: () => returnValue }).events['turn.started'](undefined, {
      session: { id: 'xyz' },
    });

    expect(setConversationId).toHaveBeenCalledWith(returnValue);
  });
});

describe('eveIntegration', () => {
  test('is named Eve', () => {
    expect(eveIntegration().name).toBe('Eve');
  });

  test('marks the client so the Vercel AI subscriber records gen_ai content by default', () => {
    const client = {} as SentryCore.Client;

    expect(isEveGenAiRecordingDefault(client)).toBe(false);

    eveIntegration().setup?.(client);

    expect(isEveGenAiRecordingDefault(client)).toBe(true);
  });
});

describe('eveTracePolicy', () => {
  afterEach(() => {
    SentryCore.getMainCarrier().__SENTRY__ = undefined;
  });

  function setupClient(options: Partial<Parameters<typeof getDefaultTestClientOptions>[0]> = {}): void {
    SentryCore.getMainCarrier().__SENTRY__ = undefined;
    const client = new TestClient(
      getDefaultTestClientOptions({ dsn: 'https://public@dsn.ingest.sentry.io/1337', ...options }),
    );
    SentryCore.setCurrentClient(client);
    client.init();
  }

  test('asks for inputs and outputs by default', () => {
    setupClient();

    expect(eveTracePolicy()).toEqual({ emit: true, recordInputs: true, recordOutputs: true });
  });

  test('always asks for outputs on eve >= 1.14, since they carry the errors of failed tools and model calls', () => {
    setupEveSpans({ frameworkVersion: '1.16.0' });
    setupClient({
      dataCollection: { genAI: { inputs: false, outputs: false } },
      integrations: [vercelAIIntegration({ recordOutputs: false })],
    });

    expect(eveTracePolicy()).toEqual({ emit: true, recordInputs: false, recordOutputs: true });
  });

  test("follows recordOutputs on eve < 1.14, where it sets the AI SDK's per-call flag", () => {
    setupEveSpans({ frameworkVersion: '1.13.2' });
    setupClient({
      dataCollection: { genAI: { inputs: false, outputs: true } },
      integrations: [vercelAIIntegration({ recordOutputs: false })],
    });

    expect(eveTracePolicy()).toEqual({ emit: true, recordInputs: false, recordOutputs: false });
  });

  test('follows dataCollection.genAI outputs on eve < 1.14', () => {
    setupEveSpans({ frameworkVersion: '1.13.2' });
    setupClient({ dataCollection: { genAI: { outputs: false } } });

    expect(eveTracePolicy()).toEqual({ emit: true, recordInputs: true, recordOutputs: false });
  });

  test("follows vercelAIIntegration's recordInputs over dataCollection.genAI", () => {
    setupClient({
      dataCollection: { genAI: { inputs: false } },
      integrations: [vercelAIIntegration({ recordInputs: true })],
    });

    expect(eveTracePolicy()).toEqual({ emit: true, recordInputs: true, recordOutputs: true });
  });

  test('asks for inputs a vercelAIIntegration recordInputs function decides on per call', () => {
    setupClient({
      dataCollection: { genAI: { inputs: false } },
      integrations: [vercelAIIntegration({ recordInputs: () => false })],
    });

    expect(eveTracePolicy()).toEqual({ emit: true, recordInputs: true, recordOutputs: true });
  });
});
