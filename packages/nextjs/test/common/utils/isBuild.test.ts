import { PHASE_PRODUCTION_BUILD } from 'next/constants.js';
import { afterEach, expect, it, vi } from 'vitest';
import { isBuild } from '../../../src/common/utils/isBuild';

afterEach(() => vi.unstubAllEnvs());

it('recognizes the production build phase exported by Next.js', () => {
  vi.stubEnv('NEXT_PHASE', PHASE_PRODUCTION_BUILD);

  expect(isBuild()).toBe(true);
});
