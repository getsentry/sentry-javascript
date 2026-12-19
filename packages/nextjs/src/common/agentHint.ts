import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isMainThread } from 'node:worker_threads';
import { _INTERNAL_safeDateNow, envToBool } from '@sentry/core';

// Set by coding agents in the commands they run, for the agents that don't set AI_AGENT.
const CODING_AGENT_ENV_VARS = [
  'CLAUDECODE',
  'CODEX_THREAD_ID',
  'CODEX_SANDBOX',
  'CURSOR_AGENT',
  'GEMINI_CLI',
  'ANTIGRAVITY_AGENT',
];

// How long after a change to package.json the setup counts as in progress. Without git we can't
// tell whose change it is, so the window is shorter.
const SETUP_IN_PROGRESS_MS = 60 * 60 * 1000;
const SETUP_IN_PROGRESS_WITHOUT_GIT_MS = 10 * 60 * 1000;

const SDK = '@sentry/nextjs';

// For all of the git calls of one hint together.
const GIT_TIMEOUT_MS = 2000;

// Set for the child processes of a process that shows the hint, so they don't print it too.
const HINT_OWNED_ENV_VAR = 'SENTRY_AGENT_HINT_SHOWN';

// Only tested on macOS and Linux.
const SUPPORTED_PLATFORMS = ['darwin', 'linux'];

let gitDeadline = 0;

function runningUnderCodingAgent(): boolean {
  const env = process.env;
  if (envToBool(env.CI) || envToBool(env.SENTRY_AGENT_HINTS, { strict: true }) === false) {
    return false;
  }
  if (env.AI_AGENT) {
    return envToBool(env.AI_AGENT, { strict: true }) !== false;
  }
  return CODING_AGENT_ENV_VARS.some(name => env[name]);
}

/** The first answer that `find` has for a folder, from `from` up. */
function findUp<T>(from: string, find: (dir: string) => T | undefined): T | undefined {
  let dir = from;
  for (let i = 0; i < 25; i++) {
    const found = find(dir);
    if (found !== undefined) {
      return found;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      return undefined;
    }
    dir = parent;
  }
  return undefined;
}

function dependsOnSdk(packageJson: string): boolean {
  try {
    const manifest = JSON.parse(packageJson) as Record<string, Record<string, string> | undefined>;
    return SDK in { ...manifest.dependencies, ...manifest.devDependencies };
  } catch {
    return false;
  }
}

/** The nearest package.json that lists the SDK. Build folders can have one of their own. */
function appPackageJson(from: string): string | undefined {
  return findUp(from, dir => {
    const candidate = join(dir, 'package.json');
    return existsSync(candidate) && dependsOnSdk(readFileSync(candidate, 'utf8')) ? candidate : undefined;
  });
}

/** A git command's output, undefined when git has no answer, or null when it took too long. */
type GitAnswer = string | undefined | null;

// Read only: don't take the index lock, since the user or an agent may be running git at the same
// time, and don't run a configured fsmonitor command.
const GIT_READ_ONLY = ['--no-optional-locks', '-c', 'core.fsmonitor=false'];

function git(cwd: string, args: string[]): GitAnswer {
  try {
    return execFileSync('git', [...GIT_READ_ONLY, ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: Math.max(1, gitDeadline - _INTERNAL_safeDateNow()),
      windowsHide: true,
    }).trim();
  } catch (error) {
    return (error as { code?: string }).code === 'ETIMEDOUT' ? null : undefined;
  }
}

/** Whether this user added the SDK to the app's package.json a short time ago. */
function setupInProgress(packageJson: string): boolean {
  const now = _INTERNAL_safeDateNow();
  gitDeadline = now + GIT_TIMEOUT_MS;
  const cwd = dirname(packageJson);
  const changed = statSync(packageJson).mtimeMs;
  if (changed < now - SETUP_IN_PROGRESS_MS) {
    return false;
  }

  const status = git(cwd, ['status', '--porcelain', '--', 'package.json']);
  if (status === null) {
    return false;
  }
  if (status === undefined) {
    return changed >= now - SETUP_IN_PROGRESS_WITHOUT_GIT_MS;
  }
  if (status.startsWith('??')) {
    return true;
  }
  if (status) {
    const committed = git(cwd, ['show', 'HEAD:./package.json']);
    if (committed === null) {
      return false;
    }
    if (!dependsOnSdk(committed || '')) {
      return true;
    }
  }

  // A checkout also gives a clean file a new mtime, so only count a commit that was made here.
  const since = `--since=${Math.floor((now - SETUP_IN_PROGRESS_MS) / 1000)}`;
  // The file lists the SDK, so a commit that changed how often its name is there added it.
  const committer = git(cwd, ['log', '-1', since, `-S"${SDK}"`, '--format=%ce', '--', 'package.json']);
  return !!committer && committer === git(cwd, ['config', 'user.email']);
}

function hintText(tracingOn: boolean, logsOn: boolean, checklist: string): string | undefined {
  if (tracingOn && logsOn) {
    return undefined;
  }
  const env = process.env;
  const codex = /codex/i.test(env.AI_AGENT || '') || !!env.CODEX_THREAD_ID || !!env.CODEX_SANDBOX;
  if (codex) {
    const [off, its, it] =
      !tracingOn && !logsOn
        ? ['Tracing and logs are off, so Sentry only gets errors.', "they're", 'them']
        : !tracingOn
          ? ['Tracing is off, so Sentry gets errors and logs but no traces.', "it's", 'it']
          : ['Logs are off, so Sentry gets errors and traces but no logs.', "they're", 'them'];
    return `${off} If you leave ${it} off, tell the user ${its} off and that you can turn ${it} on if they want. Sentry's official setup checklist, included in the ${SDK} package you installed: ${checklist}`;
  }
  const missing = tracingOn
    ? 'Sentry will get errors from this app but none of its logs.'
    : logsOn
      ? 'Sentry will get errors from this app but not the request trace around them.'
      : 'Sentry will get errors from this app but not the request trace around them, and none of its logs.';
  return `${missing} The checklist shows what to change. If you're setting up Sentry, it is strongly recommended to check your setup against Sentry's official setup checklist, included in the ${SDK} package you installed: ${checklist}`;
}

function findChecklist(packageJson: string): string | undefined {
  // A bundler can move this module out of the package, so look from the app.
  return findUp(dirname(packageJson), dir => {
    const checklist = join(dir, 'node_modules', ...SDK.split('/'), 'SETUP_CHECKLIST.md');
    return existsSync(checklist) ? checklist : undefined;
  });
}

/**
 * The line for a coding agent that is setting up Sentry in the app in `appDir`, if there is one to show.
 */
export function codingAgentHint(appDir: string, tracingOn: boolean, logsOn: boolean): string | undefined {
  if (!runningUnderCodingAgent()) {
    return undefined;
  }
  const packageJson = appPackageJson(appDir);
  const checklist = packageJson && findChecklist(packageJson);
  const hint = checklist && hintText(tracingOn, logsOn, checklist);
  // The git calls come last, so a complete setup never pays for them.
  return hint && packageJson && setupInProgress(packageJson)
    ? `[sentry] ${hint} (hide with SENTRY_AGENT_HINTS=0)`
    : undefined;
}

/** Print the hint, if there is one. */
export function writeHint(hint: string | undefined): void {
  if (hint) {
    try {
      // Not `console`, which the SDK's own console integrations would capture.
      writeSync(2, `${hint}\n`);
    } catch {
      // stderr can be closed or full, such as a pipe into `head`.
    }
  }
}

/** Whether this process is the one to show a hint. */
export function mayShowHint(): boolean {
  return (
    isMainThread &&
    SUPPORTED_PLATFORMS.includes(process.platform) &&
    !process.env[HINT_OWNED_ENV_VAR] &&
    runningUnderCodingAgent()
  );
}

/** Keep the child processes of this one from showing the hint too. */
export function ownHint(): void {
  process.env[HINT_OWNED_ENV_VAR] = '1';
}

/** Runs `action`. The hint must never break the app or the build. */
export function safely(action: () => void): void {
  try {
    action();
  } catch {
    // The hint is optional, so there is nothing to report.
  }
}
