import { afterEach, describe, expect, it, vi } from 'vitest';
import { showCodingAgentBuildHint } from '../../src/config/agentBuildHint';
import { withSentryConfig } from '../../src/config/withSentryConfig';

vi.mock('../../src/config/agentBuildHint', () => ({ showCodingAgentBuildHint: vi.fn() }));

describe('withSentryConfig()', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('points a coding agent to the setup checklist after a build', () => {
    withSentryConfig({}, { silent: true });

    expect(showCodingAgentBuildHint).toHaveBeenCalledWith(process.cwd());
  });
});
