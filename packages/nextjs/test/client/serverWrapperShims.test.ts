import { expect, it } from 'vitest';
import { withServerActionInstrumentation } from '../../src/client/serverWrapperShims';

it.each([
  ['without options', []],
  ['with options', [{ recordResponse: true }]],
])('withServerActionInstrumentation calls the action and returns its result %s', async (_, options) => {
  await expect(withServerActionInstrumentation('action', ...options, async () => 'result')).resolves.toBe('result');
});
