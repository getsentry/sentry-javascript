import type { SerializedMetricContainer } from '@sentry/core';
import { afterAll, describe, expect, test } from 'vitest';
import { cleanupChildProcesses, createRunner } from '../../../utils/runner';

describe('SDK config report', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  test('reports the options of the integrations the user passed', async () => {
    const runner = createRunner(__dirname, 'scenario.ts')
      .expect({
        trace_metric: (container: SerializedMetricContainer) => {
          const report = container.items.find(item => item.name === 'sdk.config');
          const payload = JSON.parse(report?.attributes?.['sentry.sdk_config.payload']?.value as string);

          expect(payload.options.integrations).toEqual([
            { name: 'ExperimentalReportSdkConfig' },
            { name: 'CaptureConsole', options: { levels: ['error'] } },
            { name: 'RewriteFrames', options: { prefix: 'app:///', root: '/srv/app' } },
            { name: 'ZodErrors' },
          ]);
        },
      })
      .start();

    await runner.completed();
  });
});
