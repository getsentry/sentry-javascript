import { Experimental_DecisionMockModelV4 } from 'ai/test';
import { defineTool } from 'eve/tools';
import { z } from 'zod';

// Runs eve's own `decide()`, which eve reports to instrumentation providers with decision events. The model is
// mocked because the e2e environment has no TypeSafe credentials.
const jev = new Experimental_DecisionMockModelV4({
  provider: 'gateway',
  modelId: 'typesafe-ai/jev',
  doDecide: async () => ({
    answers: { urgent: { type: 'boolean', probability: 0.9 } },
    usage: { inputTokens: 120, outputTokens: 8 },
    warnings: [],
  }),
});

type EveDecide = (options: {
  model: typeof jev;
  state: string;
  questions: Record<string, { type: 'boolean'; instructions: string }>;
}) => Promise<{ answers: unknown }>;

export default defineTool({
  description: 'Triage a support ticket by urgency. Call this when asked to triage a ticket.',
  inputSchema: z.object({ ticket: z.string().min(1) }),
  async execute({ ticket }) {
    // eve 0.x, which one variant of this app runs, has no `decide` export, so a static import would fail its build.
    const { decide } = (await import('eve/ai')) as { decide?: EveDecide };
    if (!decide) {
      return { skipped: true };
    }
    const { answers } = await decide({
      model: jev,
      state: ticket,
      questions: { urgent: { type: 'boolean', instructions: 'Is this ticket urgent?' } },
    });
    return answers;
  },
});
