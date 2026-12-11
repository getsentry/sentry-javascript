import * as Sentry from '@sentry/node';
import { experimental_decide } from 'ai';
import { Experimental_DecisionMockModelV4 } from 'ai/test';

async function run() {
  await Sentry.startSpan({ op: 'function', name: 'main' }, async () => {
    await experimental_decide({
      telemetry: { functionId: 'ticket-triage' },
      model: new Experimental_DecisionMockModelV4({
        provider: 'gateway',
        modelId: 'typesafe-ai/jev',
        doDecide: async () => ({
          answers: {
            authIssue: { type: 'boolean', probability: 0.97 },
            department: {
              type: 'choice',
              choice: 'billing',
              probabilities: { billing: 0.64, technical: 0.36 },
            },
            wantsRefund: { type: 'boolean', probability: 0.99 },
            urgency: { type: 'score', score: 1.8, probabilities: { 0: 0, 1: 0.2, 2: 0.8 } },
          },
          usage: { inputTokens: 275, outputTokens: 20 },
          // What the AI SDK TypeSafe provider returns: answer confidence moves into provider metadata.
          providerMetadata: { typesafe: { confidence: { department: 0.28 } } },
          warnings: [],
        }),
      }),
      state: [
        { type: 'text', text: 'I cannot log in, and I also want a refund for last month.' },
        { type: 'file', mediaType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUg==' },
      ],
      questions: {
        authIssue: { type: 'boolean', instructions: 'Is there a login problem?' },
        department: {
          type: 'choice',
          instructions: 'Which team should handle this?',
          criteria: { billing: 'Charges and refunds', technical: 'Bugs and outages' },
        },
        wantsRefund: { type: 'boolean', instructions: 'Is a refund requested?' },
        urgency: { type: 'score', instructions: 'How urgent is this ticket?', criteria: ['low', 'medium', 'high'] },
      },
    });
  });
}

run();
