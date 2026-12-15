import { describe } from 'vitest';
import { registerVercelAiGenerationTests } from '../../suite';

describe('Vercel AI integration (version 7)', () => {
  registerVercelAiGenerationTests('7', '^7.0.0');
});
