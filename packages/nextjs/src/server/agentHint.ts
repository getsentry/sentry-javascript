import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, sep } from 'node:path';
import type { Client } from '@sentry/core';
import { _INTERNAL_safeUnref } from '@sentry/core/server';
import { defaultStackParser } from '@sentry/node';
import {
  codingAgentHint,
  codingAgentHintAsync,
  findUp,
  mayShowHint,
  ownHint,
  safely,
  writeHint,
} from '../common/server/agentHint';

const LOG_INTEGRATIONS = ['ConsoleLogs', 'Pino'];

// When to look if the process listens on a port, which makes it a server and not a check script.
const SERVER_CHECKS_MS = [2000, 6000, 20000];

/** The files of the current stack, innermost first. */
function stackFiles(): string[] {
  return defaultStackParser(new Error().stack || '')
    .map(frame => frame.filename)
    .filter((filename): filename is string => !!filename && isAbsolute(filename))
    .reverse();
}

/**
 * The folder of the Sentry package that holds `file`, by the nearest package.json that has a name.
 * A bundler can put this module in the app's own build output, which isn't an SDK folder.
 */
function sdkDir(file: string): string | undefined {
  const dir = findUp(dirname(file), folder => {
    try {
      const { name } = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as { name?: string };
      return name ? name.startsWith('@sentry/') && folder : undefined;
    } catch {
      // No package.json in this folder, or one that doesn't parse.
      return undefined;
    }
  });
  return dir || undefined;
}

/**
 * The folder of the file that called init(): the first file of the stack outside node_modules.
 * A tool in node_modules that uses Sentry itself has none, and isn't the user's app.
 */
function callerDir(): string | undefined {
  const files = stackFiles();
  // An SDK that is linked into the app isn't in node_modules, so its own files are left out too.
  // A bundler can put the SDK and the app's code in one file of the app's build output.
  const own = files[0] && sdkDir(files[0]);
  const caller = files.find(file => !/[\\/]node_modules[\\/]/.test(file) && !(own && file.startsWith(own + sep)));
  return caller && dirname(caller);
}

function listensOnAPort(): boolean {
  // Some runtimes don't have this. There, a process that is still up counts as a server.
  const resources = process.getActiveResourcesInfo?.() ?? ['TCPServerWrap'];
  return resources.some(name => name === 'TCPServerWrap' || name === 'PipeServerWrap');
}

/** Point a coding agent at the setup checklist while Sentry is being set up. */
export function showCodingAgentHint(client: Client, agentSetupComplete: boolean | undefined): void {
  safely(() => {
    if (agentSetupComplete || !mayShowHint()) {
      return;
    }
    const appDir = callerDir();
    // With `enabled: false` Sentry gets nothing, so the line would be wrong.
    if (!appDir || client.getOptions().enabled === false) {
      return;
    }
    ownHint();

    let logCaptured = false;
    client.on('afterCaptureLog', () => {
      logCaptured = true;
    });
    const settings = (): [string, boolean, boolean, boolean] => {
      // A sample rate of 0 sets tracing up but sends no traces.
      const { tracesSampler, tracesSampleRate, dsn, integrations } = client.getOptions();
      const tracingOn = !!tracesSampler || (typeof tracesSampleRate === 'number' && tracesSampleRate > 0);
      // Without a DSN the client doesn't set its integrations up, so look at the ones it was given.
      const logsOn = logCaptured || integrations.some(({ name }) => LOG_INTEGRATIONS.includes(name));
      return [appDir, tracingOn, logsOn, !!dsn];
    };
    // A script gets the hint last, since agents often cut output with `| tail`. A server that is
    // stopped with a signal never reaches `exit`, so it gets the hint once it listens.
    let written = false;
    process.once('exit', code =>
      safely(() => {
        // After a failure, the last line should be the error. A stop signal isn't one.
        if (!written && (!code || code > 128)) {
          written = true;
          writeHint(codingAgentHint(...settings()));
        }
      }),
    );
    for (const delay of SERVER_CHECKS_MS) {
      const check = (): void =>
        safely(() => {
          if (!written && listensOnAPort()) {
            written = true;
            codingAgentHintAsync(...settings()).then(writeHint, () => undefined);
          }
        });
      _INTERNAL_safeUnref(setTimeout(check, delay));
    }
  });
}
