import { defineWorkflow } from 'void/workflows';

export default defineWorkflow<{ name: string }>({
  async run({ payload }, step) {
    return step.do('greet', async () => `Hello, ${payload.name}`);
  },
});
