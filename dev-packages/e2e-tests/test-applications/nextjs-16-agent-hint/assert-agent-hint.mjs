import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, utimesSync } from 'node:fs';

const AGENT_ENV_VARS = ['AI_AGENT', 'CLAUDECODE', 'CODEX_THREAD_ID', 'CODEX_SANDBOX', 'CURSOR_AGENT', 'GEMINI_CLI'];
const BUNDLER = process.env.E2E_NEXT_WEBPACK ? ['--webpack'] : [];
const HINT =
  /^\[sentry\] Sentry will get errors from this app but none of its logs\. .* included in the @sentry\/nextjs package you installed: (\S+SETUP_CHECKLIST\.md) \(hide with SENTRY_AGENT_HINTS=0\)$/;

/** The environment of a command that a coding agent or a person runs. The hint never prints in CI. */
function envOf(who) {
  const env = { ...process.env, CI: '', E2E_TEST_DSN: '' };
  for (const name of Object.keys(env)) {
    if (AGENT_ENV_VARS.includes(name) || name.startsWith('SENTRY_AGENT_HINT') || name.includes('SENTRY_DSN')) {
      delete env[name];
    }
  }
  return who === 'agent' ? { ...env, AI_AGENT: 'e2e-test' } : env;
}

function hintLines(stderr) {
  return stderr.split('\n').filter(line => line.includes('SETUP_CHECKLIST.md'));
}

function next(args, who) {
  const child = spawn('node_modules/.bin/next', [...args, ...BUNDLER], { env: envOf(who), detached: true });
  child.stderr.setEncoding('utf8');
  child.output = '';
  child.stderr.on('data', chunk => {
    child.output += chunk;
  });
  child.stdout.resume();
  return child;
}

async function build(who) {
  const child = next(['build'], who);
  const [code] = await new Promise(resolve => child.on('close', (...result) => resolve(result)));
  assert.equal(code, 0, child.output);
  return child.output;
}

// The hint is for a setup that is in progress: the app's package.json changed a short time ago.
utimesSync('package.json', new Date(), new Date());

const agentBuild = await build('agent');
const buildHints = hintLines(agentBuild);
assert.equal(buildHints.length, 1, agentBuild);
assert.equal(agentBuild.trimEnd().split('\n').at(-1), buildHints[0], 'The hint is the last line of the build.');
const checklist = HINT.exec(buildHints[0])?.[1];
assert.ok(checklist && existsSync(checklist), buildHints[0]);

assert.deepEqual(hintLines(await build('person')), []);

console.log('The setup hint for coding agents prints once for a build.');
