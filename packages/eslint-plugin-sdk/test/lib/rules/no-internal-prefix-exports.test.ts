import { RuleTester } from 'eslint';
import { describe, test } from 'vitest';
// @ts-expect-error untyped module
import rule from '../../../src/rules/no-internal-prefix-exports';

const filename = '/repo/packages/server-utils/src/index.ts';
const errors = [{ messageId: 'internalPrefixExport', data: { name: '_INTERNAL_foo' } }];

describe('no-internal-prefix-exports', () => {
  test('ruleTester', () => {
    const ruleTester = new RuleTester({
      parserOptions: {
        ecmaVersion: 2022,
        sourceType: 'module',
      },
    });

    ruleTester.run('no-internal-prefix-exports', rule, {
      valid: [
        { filename, code: 'export function foo() {}' },
        { filename, code: "export * from './foo';" },
        { filename, code: "import { _INTERNAL_foo } from '@sentry/core'; _INTERNAL_foo();" },
        { filename, code: "export { _INTERNAL_foo as foo } from '@sentry/core';" },
        // Not internal as a whole
        { filename: '/repo/packages/core/src/index.ts', code: 'export function _INTERNAL_foo() {}' },
        { filename: '/repo/packages/node/src/index.ts', code: 'export function _INTERNAL_foo() {}' },
        // Not part of the package's source
        { filename: '/repo/packages/server-utils/test/foo.ts', code: 'export function _INTERNAL_foo() {}' },
      ],
      invalid: [
        { filename, code: 'export function _INTERNAL_foo() {}', errors },
        { filename, code: 'export class _INTERNAL_foo {}', errors },
        { filename, code: 'export const bar = 1, _INTERNAL_foo = 2;', errors },
        { filename, code: 'const foo = 1; export { foo as _INTERNAL_foo };', errors },
        { filename, code: "export { foo as _INTERNAL_foo } from './foo';", errors },
        { filename, code: "export { _INTERNAL_foo } from '@sentry/core';", errors },
        { filename, code: "export * as _INTERNAL_foo from './foo';", errors },
      ],
    });
  });
});
