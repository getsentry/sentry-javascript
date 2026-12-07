import { readFileSync } from 'node:fs';

for (const file of ['.tmp_build_stdout', '.tmp_build_stderr']) {
  console.log(readFileSync(file, 'utf8'));
}

const events = readFileSync('.next/trace', 'utf8')
  .trim()
  .split('\n')
  .flatMap(line => JSON.parse(line));
const groups = new Map();
for (const event of events) {
  if (!Number.isFinite(event.timestamp) || !Number.isFinite(event.duration)) {
    continue;
  }
  const intervals = groups.get(event.name) || [];
  intervals.push([event.timestamp, event.timestamp + event.duration]);
  groups.set(event.name, intervals);
}

const phases = [];
for (const [name, intervals] of groups) {
  intervals.sort((a, b) => a[0] - b[0]);
  let duration = 0;
  let end = -Infinity;
  for (const [start, stop] of intervals) {
    duration += Math.max(0, stop - Math.max(start, end));
    end = Math.max(end, stop);
  }
  phases.push({ name, seconds: duration / 1e6, spans: intervals.length });
}

console.log('NEXT_BUILD_PROFILE: elapsed time per span name; overlapping spans are merged within each name.');
console.log('Different names can overlap or nest: these rows must not be added together.');
for (const phase of phases.sort((a, b) => b.seconds - a.seconds).slice(0, 40)) {
  console.log(`NEXT_BUILD_PROFILE ${JSON.stringify(phase)}`);
}

const detailedPhases = new Set(['webpack-compilation', 'webpack-close', 'make', 'seal', 'node-file-trace-build']);
for (const event of events.filter(event => detailedPhases.has(event.name))) {
  console.log(`NEXT_BUILD_DETAIL ${JSON.stringify(event)}`);
}
for (const event of events
  .filter(event => event.name.startsWith('build-module'))
  .sort((a, b) => b.duration - a.duration)
  .slice(0, 15)) {
  console.log(`NEXT_BUILD_SLOW_MODULE ${JSON.stringify(event)}`);
}
