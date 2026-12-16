import { RuleTester } from 'eslint';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, test } from 'vitest';
// @ts-expect-error untyped module
import rule from '../../../src/rules/no-impure-module-scope';

const CORE_FILE = '/repo/packages/core/src/utils/example.ts';
const FILE = '/repo/packages/server-utils/src/integrations/foo.ts';

describe('no-impure-module-scope', () => {
  test('ruleTester', () => {
    const ruleTester = new RuleTester({
      parserOptions: {
        ecmaVersion: 2022,
        sourceType: 'module',
      },
    });

    ruleTester.run('no-impure-module-scope', rule, {
      valid: [
        // Literals, functions and annotated calls.
        { filename: FILE, code: "const A = 'a'; const B = [1, { b: true }]; const C = /x/g;" },
        { filename: FILE, code: 'const f = () => 1; function g() { return h(); } class K extends Base {}' },
        {
          filename: FILE,
          code: "import { defineIntegration } from '@sentry/core'; const _foo = () => ({ name: 'Foo' }); export const fooIntegration = /* @__PURE__ */ defineIntegration(_foo);",
        },
        {
          filename: CORE_FILE,
          code: "import { defineIntegration } from '../integration'; const x = defineIntegration(() => ({}));",
        },
        {
          filename: '/repo/packages/core/src/integrations/featureFlags/example.ts',
          code: "import { defineIntegration as define } from '../../integration'; const x = define(() => ({}));",
        },
        // Reads of imports, module-scope names and known globals, and operators that do not convert.
        {
          filename: FILE,
          code: "import { A } from './a'; const B = A; const C = Object; const D = !A; const E = typeof process; const F = void 0; const G = -1;",
        },
        // The build moves instance fields into the constructor, so their keys are not evaluated with the class.
        { filename: FILE, code: "import { K } from './k'; class C { [K] = true; }" },
        { filename: FILE, code: 'const TABLE = /* @__PURE__ */ (() => [...A, ...B.map(x => x)])();' },
        // Built-ins that esbuild knows are free of side effects.
        {
          filename: FILE,
          code: "const S = Symbol('s'); const T = Symbol.for('t'); const M = new Map(); const W = new WeakSet([]);",
        },
        // Code inside functions runs only when it is called.
        { filename: FILE, code: 'export function setup() { register(); return { ...OPTIONS }; }' },
        { filename: CORE_FILE, code: "const keys = /* @__PURE__ */ (() => new Set('a b'.split(' ')))();" },
        {
          filename: CORE_FILE,
          code: "import { CACHE_GET as GET } from '@sentry/conventions/op'; const names = { [GET]: 'get' };",
        },
        {
          filename: CORE_FILE,
          code: "import { SENTRY_ORIGIN } from '@sentry/conventions/attributes'; const attrs = { [SENTRY_ORIGIN]: 'console' };",
        },
        { filename: CORE_FILE, code: "const age = 365 * 24 * 60 * 60; const pattern = new RegExp('^' + 'x' + '$');" },
        { filename: CORE_FILE, code: 'const toString = Object.prototype.toString;' },
        // Out of scope: other packages, tests, and scripts that are meant to run on load.
        { filename: '/repo/packages/browser/src/sdk.ts', code: 'register();' },
        { filename: '/repo/packages/server-utils/test/foo.test.ts', code: 'register();' },
        { filename: '/repo/packages/node/src/integrations/anr/worker.ts', code: 'start();' },
      ],
      invalid: [
        // A wrong annotation lets bundlers drop a call that must run, so the rule only suggests it.
        {
          filename: FILE,
          code: "import { defineIntegration } from '@sentry/core'; import { _foo } from './foo'; export const fooIntegration = defineIntegration(_foo);",
          output: null,
          errors: [
            {
              messageId: 'annotate',
              suggestions: [
                {
                  messageId: 'addPure',
                  output:
                    "import { defineIntegration } from '@sentry/core'; import { _foo } from './foo'; export const fooIntegration = /* @__PURE__ */ defineIntegration(_foo);",
                },
              ],
            },
          ],
        },
        {
          filename: FILE,
          code: 'const cache = new LRUMap(100);',
          output: null,
          errors: [
            {
              messageId: 'annotate',
              suggestions: [{ messageId: 'addPure', output: 'const cache = /* @__PURE__ */ new LRUMap(100);' }],
            },
          ],
        },
        {
          filename: CORE_FILE,
          code: "const keys = new Set('a b'.split(' '));",
          errors: [
            {
              messageId: 'annotate',
              type: 'NewExpression',
              suggestions: [
                { messageId: 'addPure', output: "const keys = /* @__PURE__ */ new Set('a b'.split(' '));" },
              ],
            },
          ],
        },
        {
          filename: CORE_FILE,
          code: "import { defineIntegration } from './integration'; const x = defineIntegration(fn);",
          errors: [
            {
              messageId: 'annotate',
              suggestions: [
                {
                  messageId: 'addPure',
                  output:
                    "import { defineIntegration } from './integration'; const x = /* @__PURE__ */ defineIntegration(fn);",
                },
              ],
            },
          ],
        },
        {
          filename: CORE_FILE,
          code: "import { defineIntegration } from '../integration'; const x = defineIntegration(make());",
          errors: [
            {
              messageId: 'annotate',
              suggestions: [
                {
                  messageId: 'addPure',
                  output:
                    "import { defineIntegration } from '../integration'; const x = defineIntegration(/* @__PURE__ */ make());",
                },
              ],
            },
          ],
        },
        // The arguments of an annotated call still run.
        {
          filename: FILE,
          code: 'const x = /* @__PURE__ */ create(make());',
          output: null,
          errors: [
            {
              messageId: 'annotate',
              suggestions: [
                { messageId: 'addPure', output: 'const x = /* @__PURE__ */ create(/* @__PURE__ */ make());' },
              ],
            },
          ],
        },
        { filename: FILE, code: 'const ALL = [...A, ...B];', errors: [{ messageId: 'impure' }] },
        { filename: FILE, code: "import { A } from './a'; const x = delete A.b;", errors: [{ messageId: 'impure' }] },
        { filename: FILE, code: "import { A } from './a'; const x = -A;", errors: [{ messageId: 'impure' }] },
        // esbuild keeps reads of globals it does not know, because they could throw.
        { filename: FILE, code: 'const p = process;', errors: [{ messageId: 'impure' }] },
        {
          filename: FILE,
          code: "import { K } from './k'; class C { [K]() {} }",
          errors: [{ messageId: 'impure', type: 'Identifier' }],
        },
        // The spread still runs, and a second annotation would not help.
        {
          filename: FILE,
          code: 'const x = /* @__PURE__ */ foo(...a);',
          errors: [{ messageId: 'impure', type: 'SpreadElement' }],
        },
        { filename: FILE, code: 'const X = { ...BASE, b: 1 };', errors: [{ messageId: 'impure' }] },
        { filename: FILE, code: 'const MAJOR = VERSION.major;', errors: [{ messageId: 'impure' }] },
        { filename: FILE, code: 'const NAME = `${PREFIX}_name`;', errors: [{ messageId: 'impure' }] },
        {
          filename: CORE_FILE,
          code: "import { key } from './other'; const attrs = { [key]: 1 };",
          errors: [{ messageId: 'impure' }],
        },
        {
          filename: CORE_FILE,
          code: "import { value } from './other'; const age = 24 * 60 * value;",
          errors: [{ messageId: 'impure' }],
        },
        { filename: FILE, code: 'const OPS = { [TYPES.A]: 1 };', errors: [{ messageId: 'impure' }] },
        { filename: FILE, code: 'const { a } = obj;', errors: [{ messageId: 'impure' }] },
        { filename: FILE, code: 'class A extends http.Agent {}', errors: [{ messageId: 'impure' }] },
        { filename: FILE, code: "class A { static protocols = ['http']; }", errors: [{ messageId: 'staticField' }] },
        { filename: FILE, code: 'class A { static { init(); } }', errors: [{ messageId: 'statement' }] },
        { filename: FILE, code: 'register();', errors: [{ messageId: 'statement' }] },
        { filename: FILE, code: 'Foo.protocols = [];', errors: [{ messageId: 'statement' }] },
      ],
    });
  });

  // The repository lints with oxlint, which applies suggestions only with `--fix-suggestions`.
  test('oxlint adds the annotation with --fix-suggestions, not with --fix', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'no-impure-module-scope-'));
    const file = path.join(dir, 'packages/server-utils/src/x.ts');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "import { make } from './m';\nexport const x = make();\n");
    fs.writeFileSync(
      path.join(dir, '.oxlintrc.json'),
      JSON.stringify({
        jsPlugins: [{ name: 'sdk', specifier: path.join(__dirname, '../../../src/index.js') }],
        categories: { correctness: 'off' },
        rules: { 'sdk/no-impure-module-scope': 'error' },
      }),
    );
    const oxlint = path.join(path.dirname(createRequire(__filename).resolve('oxlint/package.json')), 'bin/oxlint');
    const run = (flag: string): string => {
      try {
        execFileSync(process.execPath, [oxlint, flag, 'packages'], { cwd: dir, stdio: 'ignore' });
      } catch {
        // oxlint exits non-zero while the rule still reports.
      }
      return fs.readFileSync(file, 'utf8');
    };

    try {
      expect(run('--fix')).toContain('export const x = make();');
      expect(run('--fix-suggestions')).toContain('export const x = /* @__PURE__ */ make();');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
