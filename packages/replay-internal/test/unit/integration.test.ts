import { describe, expect, it } from 'vitest';
import { replayIntegration } from '../../src/integration';

describe('Unit | replayIntegration', () => {
  it('records the options it was created with', () => {
    const options = { maskAllText: false, blockAllMedia: false };

    expect(replayIntegration(options)._options).toEqual({ maskAllText: false, blockAllMedia: false });
  });
});
