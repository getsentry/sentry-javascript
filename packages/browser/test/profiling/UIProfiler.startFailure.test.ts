/**
 * @vitest-environment jsdom
 */

import { getGlobalScope } from '@sentry/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Sentry from '../../src/index';
import { CHUNK_INTERVAL_MS } from '../../src/profiling/UIProfiler';

// In its own file because a throwing constructor disables profiling for the lifetime of the module.
describe('UIProfiler when the next profiler instance cannot start', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(async () => {
    vi.useRealTimers();
    await Sentry.close();
    (window as any).Profiler = undefined;
  });

  it('sends the current chunk and ends the recording', async () => {
    const events: string[] = [];
    let startCount = 0;
    (window as any).Profiler = class {
      public constructor() {
        startCount++;
        if (startCount > 1) {
          events.push(`start-failed:${startCount}`);
          throw new DOMException('JS profiling is disabled by Document Policy.', 'NotAllowedError');
        }
        events.push(`start:${startCount}`);
      }
      public async stop() {
        events.push('stop:1');
        return {
          frames: [{ name: 'renderCheckout' }],
          stacks: [{ frameId: 0 }],
          samples: [
            { timestamp: 0, stackId: 0 },
            { timestamp: 10, stackId: 0 },
          ],
          resources: [],
        };
      }
    };
    const send = vi.fn().mockResolvedValue(undefined);
    Sentry.init({
      dsn: 'https://public@o.ingest.sentry.io/1',
      profileSessionSampleRate: 1,
      profileLifecycle: 'manual',
      defaultIntegrations: false,
      integrations: [Sentry.browserProfilingIntegration()],
      transport: () => ({ flush: vi.fn().mockResolvedValue(true), send }),
    });

    Sentry.uiProfiler.startProfiler();
    await vi.advanceTimersByTimeAsync(CHUNK_INTERVAL_MS * 3);

    expect(events).toEqual(['start:1', 'start-failed:2', 'stop:1']);
    expect(send.mock.calls.map(([envelope]) => envelope[1][0][0].type)).toEqual(['profile_chunk']);
    expect(getGlobalScope().getScopeData().contexts.profile).toEqual({});
  });
});
