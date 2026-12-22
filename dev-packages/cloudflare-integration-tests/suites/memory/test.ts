import { MemoryProfiler } from '@sentry-internal/test-utils';
import type { AddressInfo } from 'net';
import { createServer } from 'net';
import { expect, it, onTestFinished } from 'vitest';
import { createRunner } from '../../runner';

it('reclaims the memory of handled requests', async ({ signal }) => {
  const inspectorPort = await new Promise<number>(resolve => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });

  const runner = createRunner(__dirname)
    .withVars({ INSPECTOR_PORT: `${inspectorPort}` })
    .start(signal);
  for (let i = 0; i < 50; i++) {
    await runner.makeRequest('get', '/');
  }

  const profiler = new MemoryProfiler({ port: inspectorPort, path: '/memory' });
  onTestFinished(() => profiler.close());
  await profiler.connect();
  const baselineSnapshot = await profiler.takeHeapSnapshot();

  for (let i = 0; i < 50; i++) {
    await runner.makeRequest('get', '/');
  }

  const finalSnapshot = await profiler.takeHeapSnapshot();

  expect(profiler.compareSnapshots(baselineSnapshot, finalSnapshot).nodeGrowthPercent).toBeLessThan(1);
});
