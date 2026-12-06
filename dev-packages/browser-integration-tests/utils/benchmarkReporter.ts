import type { Reporter, TestCase, TestResult } from '@playwright/test/reporter';

export default class BenchmarkReporter implements Reporter {
  public onTestEnd(test: TestCase, result: TestResult): void {
    const builds = result.annotations
      .filter(annotation => annotation.type === 'benchmark-page-build')
      .map(annotation => JSON.parse(annotation.description!));
    // oxlint-disable-next-line no-console
    console.log(
      `[browser-benchmark] ${JSON.stringify({
        title: test.titlePath(),
        file: test.location.file,
        worker: result.workerIndex,
        status: result.status,
        durationMs: result.duration,
        builds,
      })}`,
    );
  }
}
