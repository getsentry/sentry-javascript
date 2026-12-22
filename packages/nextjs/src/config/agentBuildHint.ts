import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ModuleParser } from '@sentry/bundler-plugins/rewriter';
import { loadParser, parseModule } from '@sentry/bundler-plugins/rewriter';
import { codingAgentHint, mayShowHint, ownHint, safely, writeHint } from '../common/agentHint';

const CONFIG_FILES = /^(instrumentation(-client)?|sentry\.(server|edge|client)\.config)\.[cm]?[jt]s$/;
const SERVER_CONFIG_FILES = /^(instrumentation|sentry\.server\.config)\.[cm]?[jt]s$/;
const LOG_SETUP_CALLS = [
  'consoleLoggingIntegration',
  'pinoIntegration',
  'createSentryWinstonTransport',
  'createConsolaReporter',
];

interface Node {
  type: string;
  [key: string]: unknown;
}

/** What the Sentry config files of an app set, as far as their code can tell. */
interface ConfigFacts {
  init: boolean;
  // Options that come from somewhere else can turn on anything.
  unknownOptions: boolean;
  tracing: boolean;
  // Without a sample rate or a sampler in the code, the SDK reads SENTRY_TRACES_SAMPLE_RATE.
  tracingInCode: boolean;
  logs: boolean;
  disabled: boolean;
  setupComplete: boolean;
}

function walk(node: unknown, visit: (node: Node) => void): void {
  if (Array.isArray(node)) {
    node.forEach(child => walk(child, visit));
  } else if (node && typeof node === 'object') {
    if (typeof (node as Node).type === 'string') {
      visit(node as Node);
    }
    Object.values(node).forEach(child => walk(child, visit));
  }
}

/** The name of an identifier, or of a key or property that is written as a string. */
function nameOf(node: unknown): string | undefined {
  const { type, name, value } = (node || {}) as Node;
  return type === 'Identifier' ? (name as string) : type === 'Literal' && typeof value === 'string' ? value : undefined;
}

/** The expression inside TypeScript's `as`, `satisfies` and `!`. */
function unwrap(node: Node | undefined): Node | undefined {
  return node && /^TS(As|Satisfies|NonNull)Expression$/.test(node.type) ? unwrap(node.expression as Node) : node;
}

function memberPath(node: unknown): string {
  const { type, object, property } = (node || {}) as Node;
  return type === 'MemberExpression' ? `${memberPath(object)}.${nameOf(property)}` : nameOf(node) || '';
}

function readOptions(argument: Node | undefined, facts: ConfigFacts): void {
  const options = unwrap(argument);
  if (options?.type !== 'ObjectExpression') {
    facts.unknownOptions = true;
    return;
  }
  for (const property of options.properties as Node[]) {
    const key = property.type === 'Property' && !property.computed && nameOf(property.key);
    const value = unwrap(property.value as Node);
    if (!key) {
      // A spread, or a key that is computed.
      facts.unknownOptions = true;
    } else if (key === 'tracesSampler' || key === 'tracesSampleRate') {
      facts.tracingInCode = true;
      facts.tracing ||= key === 'tracesSampler' || !(value?.type === 'Literal' && value.value === 0);
    } else if (key === 'enabled') {
      facts.disabled = value?.type === 'Literal' && value.value === false;
    }
  }
}

function configFacts(appDir: string, files: RegExp, parse: ModuleParser): ConfigFacts {
  const facts = {
    init: false,
    unknownOptions: false,
    tracing: false,
    tracingInCode: false,
    logs: false,
    disabled: false,
    setupComplete: false,
  };
  for (const folder of [appDir, join(appDir, 'src')]) {
    for (const file of existsSync(folder) ? readdirSync(folder) : []) {
      if (!files.test(file)) {
        continue;
      }
      walk(parse(readFileSync(join(folder, file), 'utf8'), join(folder, file)), node => {
        if (node.type === 'CallExpression') {
          const callee = node.callee as Node;
          const member = callee.type === 'MemberExpression';
          const called = nameOf(member ? callee.property : callee);
          if (called === 'init' && member) {
            facts.init = true;
            readOptions((node.arguments as Node[])[0], facts);
          } else if (called && LOG_SETUP_CALLS.includes(called)) {
            facts.logs = true;
          }
        } else if (node.type === 'MemberExpression' && memberPath(node.object) === 'Sentry.logger') {
          facts.logs = true;
        } else if (node.type === 'Property' && nameOf(node.key) === 'agentSetupComplete') {
          facts.setupComplete ||= (node.value as Node).value === true;
        }
      });
    }
  }
  return facts;
}

function instrumentationIn(folder: string): boolean {
  return existsSync(folder) && readdirSync(folder).some(file => /^instrumentation\.[cm]?[jt]s$/.test(file));
}

/**
 * The hint for a build, where no Sentry client runs: a build is often the only thing an agent runs
 * on a framework app. Reads the Sentry config files of the app in `cwd`, or in the folder the
 * build command names, with the parser the build plugins use.
 */
export async function showCodingAgentBuildHint(cwd: string): Promise<void> {
  try {
    // A dev server runs the app, so the client's own hint covers it.
    const build = process.argv.indexOf('build');
    if (build < 0 || !mayShowHint()) {
      return;
    }
    ownHint();
    const target = process.argv[build + 1];
    const named = target && !target.startsWith('-') ? resolve(cwd, target) : cwd;
    const appDir = existsSync(join(named, 'package.json')) ? named : cwd;

    if (!(await loadParser())) {
      return;
    }

    process.once('exit', code =>
      safely(() => {
        // After a failed build, the last line should be the error.
        if (code) {
          return;
        }
        const all = configFacts(appDir, CONFIG_FILES, parseModule);
        // The line is about the server, so the browser's settings don't answer for it.
        const server = configFacts(appDir, SERVER_CONFIG_FILES, parseModule);
        const facts = server.init ? server : all;
        // The server config only runs when an instrumentation file loads it.
        const serverRuns = !server.init || [appDir, join(appDir, 'src')].some(folder => instrumentationIn(folder));
        if (!all.init || all.setupComplete || facts.disabled || !serverRuns) {
          return;
        }
        const envRate = parseFloat(process.env.SENTRY_TRACES_SAMPLE_RATE || '');
        const tracing = facts.tracing || (!facts.tracingInCode && envRate > 0);
        const off = facts.unknownOptions ? undefined : false;
        writeHint(codingAgentHint(appDir, tracing || off, facts.logs || off));
      }),
    );
  } catch {
    // The hint must never break the build.
  }
}
