import * as Sentry from '@sentry/node';
import { loggingTransport } from '@sentry-internal/node-integration-tests';

// One instrument file for every variant, picked by `CLAUDE_AGENT_SDK_TEST_MODE`, so each SDK version is
// installed once: the install carries the SDK's ~300 MB native CLI.
const mode = process.env.CLAUDE_AGENT_SDK_TEST_MODE;

// The scenario reads these back, to assert which errors a run captured and which it did not.
globalThis.capturedErrors = [];

Sentry.init({
  dsn: 'https://public@dsn.ingest.sentry.io/1337',
  release: '1.0',
  tracesSampleRate: 1.0,
  transport: loggingTransport,
  ...(mode === 'no-recording' ? { dataCollection: { genAI: { inputs: false, outputs: false } } } : {}),
  ...(mode === 'no-partial'
    ? { integrations: [Sentry.claudeAgentSdkIntegration({ enablePartialMessages: false })] }
    : {}),
  ...(mode === 'hooks'
    ? {
        integrations: [
          Sentry.claudeAgentSdkIntegration({
            recordInputs: call => call.operation === 'execute_tool',
            recordOutputs: call => call.operation === 'chat',
            onSpanStart: (span, call) => {
              span.setAttribute('test.hook.start', [call.operation, call.toolName].filter(Boolean).join(' '));
            },
            onSpanEnd: (span, call, { error }) => {
              span.setAttribute('test.hook.end', error ? `${call.operation} ${error.message}` : call.operation);
            },
          }),
        ],
      }
    : {}),
  beforeSend(event) {
    const exception = event.exception?.values?.[0];
    globalThis.capturedErrors.push({ value: exception?.value, mechanism: exception?.mechanism });
    return event;
  },
});
