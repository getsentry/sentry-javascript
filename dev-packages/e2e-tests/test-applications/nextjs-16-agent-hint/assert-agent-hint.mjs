import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, utimesSync } from 'node:fs';

const PORT = '3030';
const AGENT_ENV_VARS = [
  'AI_AGENT',
  'CLAUDECODE',
  'CODEX_THREAD_ID',
  'CODEX_SANDBOX',
  'CURSOR_AGENT',
  'GEMINI_CLI',
  'ANTIGRAVITY_AGENT',
];
const BUNDLER = process.env.E2E_NEXT_WEBPACK ? ['--webpack'] : [];
// Only a run of the app says that no DSN is set.
const HINT =
  /^\[sentry\] (No DSN is set, so this run sends nothing to Sentry\. When one is set: )?Sentry will get errors from this app but none of its logs\. .* included in the @sentry\/nextjs package you installed: (\S+SETUP_CHECKLIST\.md) \(hide with SENTRY_AGENT_HINTS=0\)$/;

/** The environment of a command that a coding agent runs. The hint never prints in CI. */
function agentEnv() {
  const env = { ...process.env, CI: '', E2E_TEST_DSN: '' };
  for (const name of Object.keys(env)) {
    if (AGENT_ENV_VARS.includes(name) || name.startsWith('SENTRY_AGENT_HINT') || name.includes('SENTRY_DSN')) {
      delete env[name];
    }
  }
  return { ...env, AI_AGENT: 'e2e-test' };
}

function hintLines(stderr) {
  return stderr.split('\n').filter(line => line.includes('SETUP_CHECKLIST.md'));
}

function next(args) {
  const child = spawn('node_modules/.bin/next', [...args, ...BUNDLER], { env: agentEnv(), detached: true });
  child.stderr.setEncoding('utf8');
  child.output = '';
  child.stderr.on('data', chunk => {
    child.output += chunk;
  });
  child.stdout.resume();
  return child;
}

async function build() {
  const child = next(['build']);
  const [code] = await new Promise(resolve => child.on('close', (...result) => resolve(result)));
  assert.equal(code, 0, child.output);
  return child.output;
}

async function untilHint(child) {
  const deadline = Date.now() + 120_000;
  while (!hintLines(child.output).length) {
    assert.ok(child.exitCode === null, `The dev server stopped:\n${child.output}`);
    assert.ok(Date.now() < deadline, `No hint from the dev server:\n${child.output}`);
    // A request starts the server code in a dev server that compiles on demand.
    await fetch(`http://localhost:${PORT}/`).catch(() => undefined);
    await new Promise(resolve => setTimeout(resolve, 500));
  }
}

// The hint is for a setup that is in progress: the app's package.json changed a short time ago.
utimesSync('package.json', new Date(), new Date());

const agentBuild = await build();
const buildHints = hintLines(agentBuild);
assert.equal(buildHints.length, 1, agentBuild);
assert.equal(agentBuild.trimEnd().split('\n').at(-1), buildHints[0], 'The hint is the last line of the build.');
const [, buildNote, checklist] = HINT.exec(buildHints[0]) ?? [];
assert.ok(!buildNote && checklist && existsSync(checklist), buildHints[0]);

const devServer = next(['dev', '-p', PORT]);
try {
  await untilHint(devServer);
  await fetch(`http://localhost:${PORT}/`);
  const devHints = hintLines(devServer.output);
  assert.equal(devHints.length, 1, devServer.output);
  assert.ok(HINT.exec(devHints[0])?.[1], devHints[0]);
} finally {
  process.kill(-devServer.pid, 'SIGTERM');
}

console.log('The setup hint for coding agents prints once for a build and once for a dev server.');
