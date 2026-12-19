import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type * as WorkerThreads from 'node:worker_threads';
import type * as CommonAgentHintModule from '../src/common/agentHint';
import type * as AgentBuildHintModule from '../src/config/agentBuildHint';
import type { MockInstance } from 'vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ isMainThread: true }));

vi.mock('node:fs', async importOriginal => ({
  ...(await importOriginal<typeof fs>()),
  writeSync: vi.fn(),
}));

vi.mock('node:worker_threads', async importOriginal => ({
  ...(await importOriginal<typeof WorkerThreads>()),
  get isMainThread() {
    return mocks.isMainThread;
  },
}));

const AGENT_ENV_VARS = [
  'CI',
  'AI_AGENT',
  'SENTRY_AGENT_HINTS',
  'CLAUDECODE',
  'CODEX_THREAD_ID',
  'CODEX_SANDBOX',
  'CURSOR_AGENT',
  'GEMINI_CLI',
  'ANTIGRAVITY_AGENT',
];

const hasGit = ((): boolean => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

type AgentHint = typeof CommonAgentHintModule & typeof AgentBuildHintModule;

const ONLY_LOGS_OFF = 'Sentry will get errors from this app but none of its logs.';
const TRACING_AND_LOGS_OFF = 'but not the request trace around them, and none of its logs.';

describe('coding agent hint', () => {
  let app: string;
  let checklist: string;
  let agentHint: AgentHint;
  let once: MockInstance<typeof process.once>;

  function writePackageJson(dependencies: Record<string, string>): void {
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'app', dependencies }, null, 2));
  }

  function git(args: string[], email = 'dev@example.com', date?: string): void {
    execFileSync('git', args, {
      cwd: app,
      stdio: 'ignore',
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: os.devNull,
        GIT_CONFIG_SYSTEM: os.devNull,
        GIT_AUTHOR_NAME: 'Dev',
        GIT_AUTHOR_EMAIL: email,
        GIT_COMMITTER_NAME: 'Dev',
        GIT_COMMITTER_EMAIL: email,
        ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}),
      },
    });
  }

  function commit(email?: string, date?: string): void {
    git(['init', '-q']);
    git(['config', 'user.email', 'dev@example.com']);
    git(['add', 'package.json']);
    git(['commit', '-q', '-m', 'Change dependencies'], email, date);
  }

  function changedMinutesAgo(minutes: number): void {
    const changed = new Date(Date.now() - minutes * 60 * 1000);
    fs.utimesSync(path.join(app, 'package.json'), changed, changed);
  }

  function exitProcess(code = 0): void {
    for (const [event, listener] of once.mock.calls) {
      if (event === 'exit') {
        (listener as (code: number) => void)(code);
      }
    }
  }

  function expectLine(text: string | RegExp): void {
    expect(fs.writeSync).toHaveBeenCalledWith(
      2,
      typeof text === 'string' ? expect.stringContaining(text) : expect.stringMatching(text),
    );
  }

  beforeEach(async () => {
    app = fs.mkdtempSync(path.join(os.tmpdir(), 'sentry-agent-hint-'));
    writePackageJson({ '@sentry/nextjs': '^11.0.0' });
    const installed = path.join(app, 'node_modules', '@sentry', 'nextjs');
    fs.mkdirSync(installed, { recursive: true });
    checklist = path.join(installed, 'SETUP_CHECKLIST.md');
    fs.writeFileSync(checklist, '# Sentry Next.js SDK: setup checklist');
    for (const name of AGENT_ENV_VARS) {
      vi.stubEnv(name, '');
    }
    vi.stubEnv('AI_AGENT', 'claude-code');
    vi.stubEnv('SENTRY_AGENT_HINT_SHOWN', '');
    mocks.isMainThread = true;
    // Keeps the hint's exit listeners off the test process.
    once = vi.spyOn(process, 'once').mockImplementation(() => process);
    vi.resetModules();
    // The parser picks its native part by the platform, so it loads before the tests set one.
    await (await import('@sentry/bundler-plugins/rewriter')).loadParser();
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');
    agentHint = {
      ...(await import('../src/common/agentHint')),
      ...(await import('../src/config/agentBuildHint')),
    };
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.mocked(fs.writeSync).mockClear();
    fs.rmSync(app, { recursive: true, force: true });
  });

  describe('mayShowHint()', () => {
    it('is true for a coding agent on Linux', () => {
      expect(agentHint.mayShowHint()).toBe(true);
    });

    it.each([
      ['on Windows', () => vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')],
      ['in a worker thread', () => void (mocks.isMainThread = false)],
      ['in a child of a process that shows the hint', () => vi.stubEnv('SENTRY_AGENT_HINT_SHOWN', '1')],
      ['outside a coding agent', () => vi.stubEnv('AI_AGENT', '')],
    ])('is false %s', (_, change) => {
      change();

      expect(agentHint.mayShowHint()).toBe(false);
    });
  });

  describe('codingAgentHint()', () => {
    it('points to the checklist in the package the app installed', () => {
      const hint = agentHint.codingAgentHint(app, false, false);

      expect(hint).toMatch(
        /^\[sentry\] Sentry will get errors from this app but not the request trace around them, and /,
      );
      expect(hint).toContain(
        `included in the @sentry/nextjs package you installed: ${checklist} (hide with SENTRY_AGENT_HINTS=0)`,
      );
    });

    it('is silent when the installed package has no checklist', () => {
      fs.rmSync(checklist);

      expect(agentHint.codingAgentHint(app, false, false)).toBeUndefined();
    });

    it.each([
      [false, false, 'but not the request trace around them, and none of its logs. The checklist'],
      [false, true, 'Sentry will get errors from this app but not the request trace around them. The checklist'],
      [true, false, 'Sentry will get errors from this app but none of its logs. The checklist'],
    ])('says what Sentry will not get (tracing %s, logs %s)', (tracingOn, logsOn, expected) => {
      expect(agentHint.codingAgentHint(app, tracingOn, logsOn)).toContain(expected);
    });

    it('asks Codex to tell the user', () => {
      vi.stubEnv('AI_AGENT', '');
      vi.stubEnv('CODEX_THREAD_ID', '019e');

      expect(agentHint.codingAgentHint(app, true, false)).toContain(
        "Logs are off, so Sentry gets errors and traces but no logs. If you leave them off, tell the user they're off",
      );
    });

    it('has nothing to say when traces and logs are on', () => {
      expect(agentHint.codingAgentHint(app, true, true)).toBeUndefined();
    });

    it.each([
      ['no coding agent', { AI_AGENT: '' }],
      ['CI', { CI: 'true' }],
      ['hints turned off', { SENTRY_AGENT_HINTS: '0' }],
      ['AI_AGENT turned off', { AI_AGENT: 'false' }],
    ])('is silent with %s', (_, env) => {
      for (const [name, value] of Object.entries(env)) {
        vi.stubEnv(name, value);
      }

      expect(agentHint.codingAgentHint(app, false, false)).toBeUndefined();
    });

    it.each(['CLAUDECODE', 'CURSOR_AGENT', 'GEMINI_CLI', 'ANTIGRAVITY_AGENT'])('knows the agent that sets %s', name => {
      vi.stubEnv('AI_AGENT', '');
      vi.stubEnv(name, '1');

      expect(agentHint.codingAgentHint(app, false, false)).toBeDefined();
    });

    it('finds the app from a build folder that has its own package.json', () => {
      const build = path.join(app, '.next', 'server');
      fs.mkdirSync(build, { recursive: true });
      fs.writeFileSync(path.join(app, '.next', 'package.json'), '{"type": "commonjs"}');

      expect(agentHint.codingAgentHint(build, false, false)).toBeDefined();
    });

    describe('only while Sentry is being set up', () => {
      const hint = (): string | undefined => agentHint.codingAgentHint(app, false, false);

      it('is silent in an app without a Sentry package', () => {
        writePackageJson({ express: '^5.0.0' });

        expect(hint()).toBeUndefined();
      });

      it('is silent without git when package.json changed 20 minutes ago', () => {
        changedMinutesAgo(20);

        expect(hint()).toBeUndefined();
      });

      it.runIf(hasGit)('shows for an uncommitted Sentry package, also 20 minutes later', () => {
        writePackageJson({ express: '^5.0.0' });
        commit(undefined, '2020-01-01T00:00:00');
        writePackageJson({ express: '^5.0.0', '@sentry/nextjs': '^11.0.0' });
        changedMinutesAgo(20);

        expect(hint()).toBeDefined();
      });

      it.runIf(hasGit)('is silent two hours after the change', () => {
        writePackageJson({ express: '^5.0.0' });
        commit(undefined, '2020-01-01T00:00:00');
        writePackageJson({ express: '^5.0.0', '@sentry/nextjs': '^11.0.0' });
        changedMinutesAgo(120);

        expect(hint()).toBeUndefined();
      });

      it.runIf(hasGit)('is silent when the uncommitted change adds another package', () => {
        commit(undefined, '2020-01-01T00:00:00');
        writePackageJson({ '@sentry/nextjs': '^11.0.0', express: '^5.0.0' });

        expect(hint()).toBeUndefined();
      });

      it.runIf(hasGit)('is silent when the uncommitted change adds another Sentry package', () => {
        commit(undefined, '2020-01-01T00:00:00');
        writePackageJson({ '@sentry/nextjs': '^11.0.0', '@sentry/cli': '^3.0.0' });

        expect(hint()).toBeUndefined();
      });

      it.runIf(hasGit)('is silent when this user just committed the removal of another Sentry package', () => {
        writePackageJson({ '@sentry/nextjs': '^11.0.0', '@sentry/profiling-node': '^11.0.0' });
        commit(undefined, '2020-01-01T00:00:00');
        writePackageJson({ '@sentry/nextjs': '^11.0.0' });
        git(['commit', '-q', '-am', 'Remove profiling']);

        expect(hint()).toBeUndefined();
      });

      it.runIf(hasGit)('shows for a Sentry package this user committed a moment ago', () => {
        commit();

        expect(hint()).toBeDefined();
      });

      it.runIf(hasGit)('shows when another package follows a Sentry package this user just committed', () => {
        commit();
        writePackageJson({ '@sentry/nextjs': '^11.0.0', express: '^5.0.0' });

        expect(hint()).toBeDefined();
      });

      it.runIf(hasGit)("is silent for a teammate's new commit", () => {
        commit('teammate@example.com');

        expect(hint()).toBeUndefined();
      });

      it.runIf(hasGit)('is silent for a fresh checkout of an old commit', () => {
        commit(undefined, '2020-01-01T00:00:00');

        expect(hint()).toBeUndefined();
      });
    });
  });

  describe('showCodingAgentBuildHint()', () => {
    async function build(config?: string, exitCode = 0): Promise<void> {
      if (config !== undefined) {
        fs.writeFileSync(path.join(app, 'sentry.server.config.ts'), config);
      }
      await agentHint.showCodingAgentBuildHint(app);
      exitProcess(exitCode);
    }

    beforeEach(() => {
      vi.spyOn(process, 'argv', 'get').mockReturnValue(['node', 'next', 'build']);
      fs.writeFileSync(
        path.join(app, 'instrumentation.ts'),
        "export const register = () => import('./sentry.server.config');",
      );
    });

    it.each([
      ['a sample rate above 0', 'Sentry.init({ dsn, tracesSampleRate: 0.1 });'],
      ['a shorthand sample rate', 'Sentry.init({ dsn, tracesSampleRate });'],
      ['a sample rate under a quoted key', 'Sentry.init({ dsn, "tracesSampleRate": 0.5 });'],
      [
        'a sample rate next to a spread in a list',
        'Sentry.init({ dsn, tracesSampleRate: 1, integrations: [...defaults, extra()] });',
      ],
    ])('takes %s as tracing', async (_, config) => {
      await build(config);

      expectLine(ONLY_LOGS_OFF);
    });

    it.each([
      ['a sample rate of 0', 'Sentry.init({ dsn, tracesSampleRate: 0 });'],
      ['a sample rate of 0.0', 'Sentry.init({ dsn, tracesSampleRate: 0.0 });'],
      ['a sample rate of 0 with a type', 'Sentry.init({ dsn, tracesSampleRate: 0 as number });'],
    ])('takes %s as no tracing', async (_, config) => {
      await build(config);

      expectLine(TRACING_AND_LOGS_OFF);
    });

    it.each([
      [
        'traces and logs that are set up',
        'Sentry.init({ tracesSampleRate: 1, integrations: [Sentry.consoleLoggingIntegration()] });',
      ],
      ['a setup that is marked complete', 'Sentry.init({ _experiments: { agentSetupComplete: true } });'],
      ['a config that does not set Sentry up', 'export const config = {};'],
      ['a config that turns the SDK off', 'Sentry.init({ dsn, enabled: false });'],
      ['options from another file', "import { options } from './lib/sentry';\nSentry.init(options);"],
      ['options that are spread in', 'Sentry.init({ dsn, ...sharedOptions });'],
      ['a config file that does not parse', 'Sentry.init({ dsn, tracesSampleRate: );'],
    ])('prints nothing for %s', async (_, config) => {
      await build(config);

      expect(fs.writeSync).not.toHaveBeenCalled();
    });

    it('prints nothing when no instrumentation file loads the server config', async () => {
      fs.rmSync(path.join(app, 'instrumentation.ts'));

      await build('Sentry.init({ dsn, tracesSampleRate: 0.1 });');

      expect(fs.writeSync).not.toHaveBeenCalled();
    });

    it('prints nothing on Windows', async () => {
      vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');

      await build('Sentry.init({ dsn, tracesSampleRate: 0.1 });');

      expect(fs.writeSync).not.toHaveBeenCalled();
    });

    it('prints nothing after a build that failed', async () => {
      await build('Sentry.init({ dsn, tracesSampleRate: 0.1 });', 1);

      expect(fs.writeSync).not.toHaveBeenCalled();
    });

    it('prints nothing for a dev server', async () => {
      vi.spyOn(process, 'argv', 'get').mockReturnValue(['node', 'next', 'dev']);

      await build('Sentry.init({ dsn });');

      expect(fs.writeSync).not.toHaveBeenCalled();
    });

    it('takes a sample rate from the environment as tracing', async () => {
      vi.stubEnv('SENTRY_TRACES_SAMPLE_RATE', '0.2');

      await build('Sentry.init({ dsn });');

      expectLine(ONLY_LOGS_OFF);
    });

    it('lets a sample rate of 0 in the code win over the environment', async () => {
      vi.stubEnv('SENTRY_TRACES_SAMPLE_RATE', '1');

      await build('Sentry.init({ dsn, tracesSampleRate: 0 });');

      expectLine(TRACING_AND_LOGS_OFF);
    });

    it("doesn't take the browser's tracing for the server's", async () => {
      fs.writeFileSync(path.join(app, 'instrumentation-client.ts'), 'Sentry.init({ dsn, tracesSampleRate: 1 });');

      await build('Sentry.init({ dsn });');

      expectLine(TRACING_AND_LOGS_OFF);
    });

    it('reads a config file in plain JavaScript', async () => {
      fs.writeFileSync(path.join(app, 'sentry.server.config.js'), 'Sentry.init({ dsn, tracesSampleRate: 1 });');

      await build();

      expectLine(ONLY_LOGS_OFF);
    });

    it('reads TypeScript syntax around the options', async () => {
      await build(
        'const rate: number = 1;\nSentry.init({ dsn: process.env.SENTRY_DSN as string, tracesSampleRate: rate } satisfies Options);',
      );

      expectLine(ONLY_LOGS_OFF);
    });

    it('reads the app in the folder the build command names', async () => {
      const web = path.join(app, 'apps', 'web');
      fs.mkdirSync(web, { recursive: true });
      fs.renameSync(path.join(app, 'package.json'), path.join(web, 'package.json'));
      fs.writeFileSync(path.join(web, 'sentry.server.config.ts'), 'Sentry.init({ dsn, tracesSampleRate: 1 });');
      fs.renameSync(path.join(app, 'instrumentation.ts'), path.join(web, 'instrumentation.ts'));
      vi.spyOn(process, 'argv', 'get').mockReturnValue(['node', 'next', 'build', './apps/web']);

      await build();

      expectLine(ONLY_LOGS_OFF);
    });
  });
});
