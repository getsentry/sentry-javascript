import { writeFileSync } from 'node:fs';

export default class BunBenchmarkReporter {
  modules = [];
  starts = new Map();
  onTestModuleStart(module) {
    this.starts.set(module.id, Date.now());
  }
  onTestModuleEnd(module) {
    this.modules.push({
      project: module.project.name,
      file: module.moduleId,
      started: this.starts.get(module.id),
      ended: Date.now(),
      state: module.state(),
      diagnostic: module.diagnostic(),
      tests: [...module.children.allTests()].map(test => ({
        name: test.fullName,
        result: test.result(),
        diagnostic: test.diagnostic(),
      })),
    });
  }
  onTestRunEnd() {
    writeFileSync(process.env.BUN_BENCHMARK_REPORT, JSON.stringify(this.modules));
  }
}
