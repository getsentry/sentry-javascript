import type { Envelope, EnvelopeItemType, SerializedStreamedSpan } from '@sentry/core';
import { normalize } from '@sentry/core';
import { createBasicSentryServer } from '@sentry-internal/test-utils';
import { spawn, spawnSync } from 'child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'fs';
import { join } from 'path';
import { inspect, stripVTControlCharacters } from 'util';
import { expect, inject, onTestFinished } from 'vitest';
import { getSpansFromEnvelope } from './spanUtils';

declare module 'vitest' {
  interface ProvidedContext {
    setup: 'cf' | 'wrangler';
  }
}

// `wrangler dev` prints `Ready on <url>`, and `vite preview` and `vite dev` print `Local: <url>`.
const READY_URL_REGEX = /(?:Ready on|Local:)\s+(https?:\/\/[^\s]+)/;

const CLEANUP_STEPS = new Set<() => void>();

export function cleanupChildProcesses(): void {
  for (const step of CLEANUP_STEPS) {
    step();
  }
  CLEANUP_STEPS.clear();
}

process.on('exit', cleanupChildProcesses);

async function waitForExit(childProcess: ReturnType<typeof spawn> | undefined): Promise<void> {
  // A process that failed to spawn has no `pid` and never emits `exit`.
  if (childProcess?.pid === undefined || childProcess.exitCode !== null || childProcess.signalCode !== null) {
    return;
  }
  await new Promise(resolve => childProcess.once('exit', resolve));
}

function getViteConfigArgs(testPath: string): string[] {
  return existsSync(join(testPath, 'vite.config.mts')) ? [] : ['--config', join(__dirname, 'vite.worker.config.mts')];
}

function runViteBuild(testPath: string, env: NodeJS.ProcessEnv): void {
  const result = spawnSync('vite', ['build', ...getViteConfigArgs(testPath)], {
    cwd: testPath,
    env,
    stdio: process.env.DEBUG ? 'inherit' : 'ignore',
  });
  if (result.status !== 0) {
    throw new Error(`vite build failed for ${testPath} (exit code ${result.status})`);
  }
}

/**
 * Builds a suite, and uses `cloudflare.worker.config.ts` when the suite has no `cloudflare.config.ts`. The plugins read
 * the file only from the folder of the suite, so a symlink is there during the build. `vite preview` does not need it.
 */
function runCfBuild(testPath: string, env: NodeJS.ProcessEnv): void {
  const configPath = join(testPath, 'cloudflare.config.ts');
  // A run that was killed during the build leaves its symlink behind.
  if (lstatSync(configPath, { throwIfNoEntry: false })?.isSymbolicLink()) {
    rmSync(configPath);
  }
  if (existsSync(configPath)) {
    runViteBuild(testPath, env);
    return;
  }

  symlinkSync(join(__dirname, 'cloudflare.worker.config.ts'), configPath);
  try {
    runViteBuild(testPath, env);
  } finally {
    rmSync(configPath);
  }
}

/**
 * Starts the Worker of a suite with a `cloudflare.config.ts`, the config file of the `cf` CLI and of
 * `@cloudflare/vite-plugin` v2.
 *
 * `vite build` is the command that `cf build` runs. The runner starts it directly, because `cf` needs a `package.json`
 * and a `node_modules` folder in each suite. `cf` has no command to serve a build, so `vite preview` does that. Both
 * commands get `vars` as environment variables, which `cloudflare.config.ts` reads with `bindings.secret()`.
 *
 * A suite without a `vite.config.mts` uses `vite.worker.config.mts`. A suite with its own config must set
 * `cloudflare({ inspectorPort: false })`. Without it, parallel tests search for a free inspector port at the same time,
 * and some of them fail with `EADDRINUSE`.
 */
function startCfWorker(
  testPath: string,
  vars: Record<string, string>,
  signal: AbortSignal | undefined,
): ReturnType<typeof spawn> {
  // `vite preview` keeps the state of Durable Objects and KV namespaces here between runs.
  rmSync(join(testPath, '.cloudflare'), { recursive: true, force: true });

  const env = {
    ...process.env,
    ...vars,
    // Node loads `cloudflare.config.ts` as ESM, and warns in each run that this package has no `"type": "module"`.
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --disable-warning=MODULE_TYPELESS_PACKAGE_JSON`.trim(),
  };
  runCfBuild(testPath, env);

  // Requests go to `localhost`, which can resolve to `::1`. The IPv4 listener keeps the client address at
  // `127.0.0.1`, which the event expectations check.
  return spawn('vite', ['preview', ...getViteConfigArgs(testPath), '--host', '127.0.0.1', '--port', '0'], {
    cwd: testPath,
    env,
    stdio: ['ignore', 'pipe', 'inherit'],
    signal,
  });
}

/** Starts the Worker of a suite with `vite dev`, which needs no build. */
function startViteDevServer(
  testPath: string,
  vars: Record<string, string>,
  signal: AbortSignal | undefined,
): ReturnType<typeof spawn> {
  return spawn('vite', ['dev', '--host', '127.0.0.1', '--port', '0'], {
    cwd: testPath,
    // A Worker with a `wrangler.jsonc` gets the environment variables of this process only with this flag.
    env: { ...process.env, ...vars, CLOUDFLARE_INCLUDE_PROCESS_ENV: 'true' },
    stdio: ['ignore', 'pipe', 'inherit'],
    signal,
  });
}

/**
 * Resolve the wrangler config `wrangler dev` should serve for a worker.
 *
 * Most suites run straight from source (`wrangler dev --config <name>.jsonc`).
 * A suite that opts into the Sentry Vite plugin instead ships a `vite.config.*`
 * (and no top-level `main` in its wrangler config): for those we run `vite build`
 * first — so the plugin's build-time auto-instrumentation transform runs — and
 * point wrangler at the generated config under `dist/<worker>/wrangler.json`.
 *
 * `wranglerConfigName` selects which source config the Vite build corresponds to
 * (`wrangler.jsonc` for the main worker, `wrangler-sub-worker.jsonc` for a sub),
 * so a Vite suite's generated output is matched to the right worker.
 */
function resolveWorkerConfig(testPath: string, wranglerConfigName: string): string {
  const sourceConfig = join(testPath, wranglerConfigName);
  const viteConfig = ['vite.config.ts', 'vite.config.mts', 'vite.config.js', 'vite.config.mjs']
    .map(name => join(testPath, name))
    .find(existsSync);

  // No Vite config → serve the source wrangler config unchanged (existing path).
  if (!viteConfig) {
    return sourceConfig;
  }

  const result = spawnSync('vite', ['build'], { cwd: testPath, stdio: process.env.DEBUG ? 'inherit' : 'ignore' });
  if (result.status !== 0) {
    throw new Error(`vite build failed for ${testPath} (exit code ${result.status})`);
  }

  // `@cloudflare/vite-plugin` emits one directory per worker under `dist/`, each
  // containing a resolved `wrangler.json`. Match the one whose original config is
  // this worker's source config so multi-worker suites map correctly.
  const distDir = join(testPath, 'dist');
  const builtConfig = readdirSync(distDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => join(distDir, entry.name, 'wrangler.json'))
    .find(configPath => existsSync(configPath) && builtFromSource(configPath, sourceConfig));

  if (!builtConfig) {
    throw new Error(`Could not locate a Vite-built wrangler config for ${sourceConfig} under ${distDir}`);
  }
  return builtConfig;
}

/** Whether a generated `wrangler.json` was built from the given source config. */
function builtFromSource(builtConfigPath: string, sourceConfigPath: string): boolean {
  try {
    const built = JSON.parse(readFileSync(builtConfigPath, 'utf8')) as { userConfigPath?: string; configPath?: string };
    return built.userConfigPath === sourceConfigPath || built.configPath === sourceConfigPath;
  } catch {
    return false;
  }
}

type RetryOptions = { maxRetries?: number; retryDelayMs?: number };

// The Worker process can report "Ready" before it can actually handle requests.
// This retries fetch on connection errors and transient 500 responses to handle this race condition.
// The budget (maxRetries * retryDelayMs) must cover the "ready-but-not-serving" window, which can be
// several seconds on a loaded CI runner — hence a generous default.
//
// Requests expected to fail must disable retries (`maxRetries: 1`), because their 500 or connection
// reset is indistinguishable from a transient startup failure and retrying only repeats the exception.
async function fetchWithRetry(
  url: string,
  init: RequestInit,
  { maxRetries = 75, retryDelayMs = 200 }: RetryOptions = {},
): Promise<Response> {
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      const res = await fetch(url, init);

      if (res.status === 500 && attempt < maxRetries - 1) {
        if (process.env.DEBUG) log(`Got 500, retrying (attempt ${attempt + 1}/${maxRetries})...`);
        await new Promise(r => setTimeout(r, retryDelayMs));
        continue;
      }

      return res;
    } catch (e) {
      const isConnectionError =
        e instanceof Error && (e.message.includes('ECONNREFUSED') || e.message.includes('fetch failed'));

      if (isConnectionError && attempt < maxRetries - 1) {
        if (process.env.DEBUG) log(`Request failed, retrying (attempt ${attempt + 1}/${maxRetries})...`);
        await new Promise(r => setTimeout(r, retryDelayMs));
        continue;
      }

      throw e;
    }
  }

  throw new Error('fetchWithRetry: unreachable');
}

function deferredPromise<T = void>(): {
  resolve: (val: T) => void;
  reject: (reason?: unknown) => void;
  promise: Promise<T>;
} {
  let resolve;
  let reject;
  const promise = new Promise<T>((res, rej) => {
    resolve = (val: T) => {
      res(val);
    };
    reject = (reason: Error) => {
      rej(reason);
    };
  });
  if (!resolve || !reject) {
    throw new Error('Failed to create deferred promise');
  }
  return {
    resolve,
    reject,
    promise,
  };
}

type Expected = Envelope | ((envelope: Envelope) => void);

/** Either the name of the segment span, or a predicate over it. */
type SegmentMatcher = string | ((segmentSpan: SerializedStreamedSpan) => boolean);

type StartResult = {
  completed(): Promise<void>;
  /** Every non-ignored envelope received so far, matched or not, for count assertions. */
  getReceivedEnvelopes(): Envelope[];
  /** The port that serves the Worker, once it is ready. */
  getPort(): Promise<number>;
  makeRequest<T>(
    method: 'get' | 'post' | 'head',
    path: string,
    options?: { headers?: Record<string, string>; data?: BodyInit; expectError?: boolean },
  ): Promise<T | undefined>;
  makeRequestAndWaitForEnvelope<T>(
    method: 'get' | 'post' | 'head',
    path: string,
    expected: Expected | Expected[],
    options?: { headers?: Record<string, string>; data?: BodyInit; expectError?: boolean },
  ): Promise<T | undefined>;
  /**
   * Accumulates spans across envelopes, grouped by trace, and resolves with the spans of the first
   * trace that satisfies `isDone`.
   *
   * A trace reaches the mock server in more than one envelope: the span buffer flushes on a timer, so
   * a segment that is still open when its children flush arrives separately, and a Durable Object or a
   * service binding sends its own spans from its own isolate. Anything asserting on a whole trace has
   * to accumulate rather than read a single envelope.
   */
  collectStreamedSpans(isDone: (spansOfTrace: SerializedStreamedSpan[]) => boolean): Promise<SerializedStreamedSpan[]>;
  /**
   * Accumulates the spans of a trace until its segment span has arrived.
   *
   * Only use this to assert on the segment span itself. The segment span ends last, but each
   * envelope is its own request to the mock server, so the segment can still be *received* before
   * the envelope carrying its children. A suite that asserts on the children has to wait for those
   * children by name or by count through `collectStreamedSpans`.
   */
  collectStreamedSpansUntilSegment(segment: SegmentMatcher): Promise<SerializedStreamedSpan[]>;
};

/** Creates a test runner */
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
export function createRunner(...paths: string[]) {
  const testPath = join(...paths);

  // controls whether envelopes are expected in predefined order or not
  let unordered = false;
  let failOnUnexpected = false;

  if (!existsSync(testPath)) {
    throw new Error(`Test scenario not found: ${testPath}`);
  }

  const expectedEnvelopes: Expected[] = [];
  // By default, we ignore session & sessions
  const ignored: Set<EnvelopeItemType> = new Set(['session', 'sessions', 'client_report']);
  let serverUrl: string | undefined;
  const extraVars: Record<string, string> = {};
  const extraWranglerArgs: string[] = [];
  let inspectorPort = 0;
  let viteDev = false;

  return {
    withServerUrl: function (url: string) {
      serverUrl = url;
      return this;
    },
    withWranglerArgs: function (...args: string[]) {
      extraWranglerArgs.push(...args);
      return this;
    },
    /** Serves the V8 inspector of the main worker on this port, instead of on a random one. */
    withInspectorPort: function (port: number) {
      inspectorPort = port;
      return this;
    },
    /** Serves the Worker with `vite dev`, without a build. The suite needs its own `vite.config.mts`. */
    withViteDev: function () {
      viteDev = true;
      return this;
    },
    /** Sets environment variables for the Worker. `cloudflare.config.ts` must declare a binding for each of them. */
    withVars: function (vars: Record<string, string>) {
      Object.assign(extraVars, vars);
      return this;
    },
    expect: function (expected: Expected) {
      expectedEnvelopes.push(expected);
      return this;
    },
    expectN: function (n: number, expected: Expected) {
      for (let i = 0; i < n; i++) {
        expectedEnvelopes.push(expected);
      }
      return this;
    },
    unordered: function () {
      unordered = true;
      return this;
    },
    failOnUnexpected: function () {
      failOnUnexpected = true;
      return this;
    },
    ignore: function (...types: EnvelopeItemType[]) {
      types.forEach(t => ignored.add(t));
      return this;
    },
    unignore: function (...types: EnvelopeItemType[]) {
      for (const t of types) {
        ignored.delete(t);
      }
      return this;
    },
    start: function (signal?: AbortSignal): StartResult {
      let child: ReturnType<typeof spawn> | undefined;
      let childSubWorker: ReturnType<typeof spawn> | undefined;
      let closeMockServer: (() => void) | undefined;
      // True after `cleanupThisRunner` ran. The async startup below checks it, so a mock server that
      // comes up after the teardown is closed and no Worker is started.
      let disposed = false;

      function cleanupThisRunner(): void {
        disposed = true;
        CLEANUP_STEPS.delete(cleanupThisRunner);
        child?.kill();
        childSubWorker?.kill();
        closeMockServer?.();
        closeMockServer = undefined;
      }

      // A suite that asserts on streamed spans never calls `completed()`, so `isComplete` never
      // settles and its worker would stay alive until the vitest process exits. With one such suite
      // per file, a full run ends up with dozens of Worker processes competing for the
      // machine, and the later suites time out. Tie the teardown to the test instead.
      onTestFinished(async () => {
        cleanupThisRunner();
        // The next test of the suite uses the same folder, so the Worker must not write to it anymore.
        await Promise.all([waitForExit(child), waitForExit(childSubWorker)]);
      });
      CLEANUP_STEPS.add(cleanupThisRunner);

      const { resolve, reject, promise: isComplete } = deferredPromise();

      const spanWaiters: {
        onSpans: (spans: SerializedStreamedSpan[]) => boolean;
        resolve: () => void;
        reject: (e: unknown) => void;
      }[] = [];
      let failure: unknown;

      // `reject` is called from background event handlers (child process `error`/`exit`, mock server
      // callbacks) that fire at arbitrary times relative to the test's `await` points. If `reject` runs
      // while nothing is awaiting `isComplete` yet (e.g. a child transiently exits while the test is
      // parked in `makeRequest`), the rejection has no handler attached and surfaces as an unhandled
      // promise rejection — which Vitest reports as a spurious "Unhandled error" that fails the whole
      // suite. Attaching a catch keeps the promise "handled"; the real rejection is still delivered
      // to callers via `completed()`, so genuine failures still fail the test.
      //
      // A test that only asserts on streamed spans never calls `completed()`, so the same rejection is
      // handed to the span waiters as well. Without it, a worker that fails to boot would surface as a
      // Vitest timeout instead of the actual error.
      isComplete.catch(e => {
        failure = e;
        for (const waiter of spanWaiters.splice(0)) {
          waiter.reject(e);
        }
      });

      const expectedEnvelopeCount = expectedEnvelopes.length;
      const receivedEnvelopes: Envelope[] = [];

      let envelopeCount = 0;
      let unexpectedEnvelopeError: Error | undefined;
      const envelopeWaiters: { expected: Expected; resolve: () => void; reject: (e: unknown) => void }[] = [];
      const {
        resolve: setWorkerPort,
        reject: rejectWorkerPort,
        promise: workerPortPromise,
      } = deferredPromise<number>();
      workerPortPromise.catch(() => {
        // handled in `makeRequest`
      });

      /** Called after each expect callback to check if we're complete */
      function expectCallbackCalled(): void {
        envelopeCount++;
        if (envelopeCount === expectedEnvelopeCount) {
          resolve();
        }
      }

      function waitForEnvelope(expected: Expected): Promise<void> {
        return new Promise((resolveWaiter, rejectWaiter) => {
          envelopeWaiters.push({ expected, resolve: resolveWaiter, reject: rejectWaiter });
        });
      }

      /** Resolves once `onSpans` returns true for the spans of an arriving span envelope. */
      function waitForSpans(onSpans: (spans: SerializedStreamedSpan[]) => boolean): Promise<void> {
        return new Promise((resolveWaiter, rejectWaiter) => {
          if (failure) {
            rejectWaiter(failure);
            return;
          }
          spanWaiters.push({ onSpans, resolve: resolveWaiter, reject: rejectWaiter });
        });
      }

      /**
       * Span waiters observe the envelope stream, they never consume from it: a suite can assert on
       * streamed spans and on error envelopes at the same time.
       */
      function notifySpanWaiters(envelope: Envelope): void {
        const spans = getSpansFromEnvelope(envelope);
        if (!spans.length) {
          return;
        }

        for (const waiter of spanWaiters.slice()) {
          let done: boolean;
          try {
            done = waiter.onSpans(spans);
          } catch (e) {
            spanWaiters.splice(spanWaiters.indexOf(waiter), 1);
            waiter.reject(e);
            continue;
          }

          if (done) {
            spanWaiters.splice(spanWaiters.indexOf(waiter), 1);
            waiter.resolve();
          }
        }
      }

      function assertEnvelopeMatches(expected: Expected, envelope: Envelope): void {
        if (typeof expected === 'function') {
          expected(envelope);
        } else {
          expect(envelope).toEqual(expected);
        }
      }

      function newEnvelope(envelope: Envelope): void {
        if (process.env.DEBUG) log('newEnvelope', inspect(envelope, false, null, true));

        notifySpanWaiters(envelope);

        const envelopeItemType = envelope[1][0][0].type;

        if (ignored.has(envelopeItemType)) {
          return;
        }

        receivedEnvelopes.push(envelope);

        // Resolve per-request waiters first, matching in any order so a request
        // expecting multiple envelopes isn't sensitive to their arrival order.
        if (envelopeWaiters.length > 0) {
          const waiterIndex = envelopeWaiters.findIndex(waiter => {
            try {
              assertEnvelopeMatches(waiter.expected, envelope);
              return true;
            } catch {
              return false;
            }
          });

          if (waiterIndex >= 0) {
            envelopeWaiters.splice(waiterIndex, 1)[0]!.resolve();
            return;
          }
        }

        try {
          if (unordered) {
            // find any matching expected envelope
            const matchIndex = expectedEnvelopes.findIndex(candidate => {
              try {
                assertEnvelopeMatches(candidate, envelope);
                return true;
              } catch {
                return false;
              }
            });

            // no match found
            if (matchIndex < 0) {
              if (failOnUnexpected) {
                unexpectedEnvelopeError ??= new Error('Received an unexpected envelope');
                reject(unexpectedEnvelopeError);
              }
              return;
            }

            // remove the matching expected envelope
            expectedEnvelopes.splice(matchIndex, 1);
          } else {
            // in ordered mode we just look at the next expected envelope
            const expected = expectedEnvelopes.shift();

            if (!expected) {
              return;
            }

            assertEnvelopeMatches(expected, envelope);
          }

          expectCallbackCalled();
        } catch (e) {
          reject(e);
        }
      }

      createBasicSentryServer(newEnvelope, '127.0.0.1')
        .then(async ([mockServerPort, mockServerClose]) => {
          // The test can end before the mock server is up, e.g. when it throws right after `start()`.
          if (disposed) {
            mockServerClose();
            return;
          }
          closeMockServer = mockServerClose;

          if (process.env.DEBUG) log('Starting scenario', testPath);

          const onChildError = (e: Error) => {
            // eslint-disable-next-line no-console
            console.error('Error starting child process:', e);
            reject(e);
          };

          // Inspired by workers-sdk: https://github.com/cloudflare/workers-sdk/blob/main/packages/wrangler/e2e/helpers/wrangler.ts
          function waitForReady(childProcess: ReturnType<typeof spawn>): Promise<number> {
            return new Promise((resolve, reject) => {
              const stdout = childProcess.stdout;
              if (!stdout) {
                reject(new Error('No stdout available'));
                return;
              }

              let output = '';
              stdout.on('data', (chunk: Buffer) => {
                const text = chunk.toString();
                if (process.env.DEBUG) process.stdout.write(text);
                output += text;

                // Vite colors the URL when `CI` is set, also when its output is a pipe.
                const match = stripVTControlCharacters(output).match(READY_URL_REGEX);
                if (match?.[1]) {
                  resolve(parseInt(new URL(match[1]).port, 10));
                }
              });

              childProcess.on('close', (code, sig) => {
                reject(new Error(`The Worker process exited with code ${code} (signal ${sig}) before becoming ready`));
              });
            });
          }

          const vars = {
            SENTRY_DSN: `http://public@127.0.0.1:${mockServerPort}/1337`,
            SERVER_URL: serverUrl ?? '',
            ...extraVars,
          };

          if (viteDev) {
            child = startViteDevServer(testPath, vars, signal);
          } else if (inject('setup') === 'cf') {
            child = startCfWorker(testPath, vars, signal);
          } else {
            if (existsSync(join(testPath, 'wrangler-sub-worker.jsonc'))) {
              childSubWorker = spawn(
                'wrangler',
                [
                  'dev',
                  '--config',
                  resolveWorkerConfig(testPath, 'wrangler-sub-worker.jsonc'),
                  '--show-interactive-dev-session',
                  'false',
                  '--var',
                  `SENTRY_DSN:http://public@127.0.0.1:${mockServerPort}/1337`,
                  '--ip',
                  '127.0.0.1',
                  '--port',
                  '0',
                  '--inspector-port',
                  '0',
                ],
                { stdio: ['ignore', 'pipe', 'inherit'], signal },
              );

              childSubWorker.on('error', onChildError);
              childSubWorker.on('exit', code => {
                // The teardown stops the sub-worker.
                if (disposed) {
                  return;
                }
                onChildError(new Error(`Sub-worker exited with code ${code}`));
              });

              await waitForReady(childSubWorker);

              if (disposed) {
                return;
              }
            }

            child = spawn(
              'wrangler',
              [
                'dev',
                '--config',
                resolveWorkerConfig(testPath, 'wrangler.jsonc'),
                '--show-interactive-dev-session',
                'false',
                '--var',
                `SENTRY_DSN:http://public@127.0.0.1:${mockServerPort}/1337`,
                '--var',
                `SERVER_URL:${serverUrl}`,
                // Requests go to `localhost`, which can resolve to `::1`. The IPv4 listener keeps the
                // client address at `127.0.0.1`, which the event expectations check.
                '--ip',
                '127.0.0.1',
                '--port',
                '0',
                '--inspector-port',
                `${inspectorPort}`,
                ...extraWranglerArgs,
              ],
              { stdio: ['ignore', 'pipe', 'inherit'], signal },
            );
          }
          child.on('error', onChildError);

          setWorkerPort(await waitForReady(child));
        })
        .catch(e => {
          rejectWorkerPort(e);
          reject(e);
        });

      return {
        completed: async function (): Promise<void> {
          await isComplete;
          if (unexpectedEnvelopeError) {
            throw unexpectedEnvelopeError;
          }
        },
        getReceivedEnvelopes: function (): Envelope[] {
          return receivedEnvelopes;
        },
        getPort: function (): Promise<number> {
          return workerPortPromise;
        },
        makeRequest: async function <T>(
          method: 'get' | 'post' | 'head',
          path: string,
          options: { headers?: Record<string, string>; data?: BodyInit; expectError?: boolean } = {},
        ): Promise<T | undefined> {
          const url = `http://localhost:${await workerPortPromise}${path}`;
          const body = options.data;
          const headers = options.headers || {};
          const expectError = options.expectError || false;

          if (process.env.DEBUG) log('making request', method, url, headers, body);

          let res: Response;
          try {
            res = await fetchWithRetry(url, { headers, method, body }, expectError ? { maxRetries: 1 } : {});
          } catch (e) {
            if (expectError) {
              return undefined;
            }
            throw e;
          }

          if (expectError) {
            if (res.ok) {
              throw new Error(`Expected request to "${path}" to fail, but got a ${res.status} response`);
            }
            return undefined;
          }

          if (!res.ok) {
            const responseBody = await res.text().catch(() => '');
            throw new Error(
              `Expected request to "${path}" to succeed, but got a ${res.status} response: ${responseBody.slice(0, 500)}`,
            );
          }

          if (res.headers.get('content-type')?.includes('application/json')) {
            return res.json();
          }

          return (await res.text()) as T;
        },
        makeRequestAndWaitForEnvelope: async function <T>(
          method: 'get' | 'post' | 'head',
          path: string,
          expected: Expected | Expected[],
          options: { headers?: Record<string, string>; data?: BodyInit; expectError?: boolean } = {},
        ): Promise<T | undefined> {
          // `Expected` includes `Envelope`, which is itself an array, so `Array.isArray` can't
          // distinguish a single `Envelope` from an `Expected[]`. Callers pass expectation
          // callbacks (or an array of them), so the narrowed value is always `Expected[]`.
          const expectations = (Array.isArray(expected) ? expected : [expected]) as Expected[];
          const envelopePromises = expectations.map(e => waitForEnvelope(e));
          const result = await this.makeRequest<T>(method, path, options);
          await Promise.all(envelopePromises);
          return result;
        },
        collectStreamedSpans: function (
          isDone: (spansOfTrace: SerializedStreamedSpan[]) => boolean,
        ): Promise<SerializedStreamedSpan[]> {
          const spansByTrace = new Map<string, SerializedStreamedSpan[]>();
          let matched: SerializedStreamedSpan[] = [];

          const collected = waitForSpans(spans => {
            for (const span of spans) {
              const spansOfTrace = spansByTrace.get(span.trace_id);
              if (spansOfTrace) {
                spansOfTrace.push(span);
              } else {
                spansByTrace.set(span.trace_id, [span]);
              }
            }

            // Every trace is a candidate, so a trace that never satisfies `isDone` cannot hold up the
            // one that does. Insertion order means the earliest-arriving trace wins a tie.
            for (const spansOfTrace of spansByTrace.values()) {
              if (isDone(spansOfTrace)) {
                matched = spansOfTrace;
                return true;
              }
            }

            return false;
          }).then(() => matched);

          // A test creates this promise before its request and awaits it after. If the test fails in
          // between, nothing observes a rejection here, and Vitest reports a second "Unhandled error".
          collected.catch(() => {});

          return collected;
        },
        collectStreamedSpansUntilSegment: function (segment: SegmentMatcher): Promise<SerializedStreamedSpan[]> {
          const matchesSegment =
            typeof segment === 'string' ? (span: SerializedStreamedSpan) => span.name === segment : segment;

          return this.collectStreamedSpans(spansOfTrace =>
            spansOfTrace.some(span => span.is_segment && matchesSegment(span)),
          );
        },
      };
    },
  };
}

function log(...args: unknown[]): void {
  // eslint-disable-next-line no-console
  console.log(...args.map(arg => normalize(arg)));
}
