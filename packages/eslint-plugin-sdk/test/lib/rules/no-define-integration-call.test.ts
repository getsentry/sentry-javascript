import { RuleTester } from 'eslint';
import { describe, test } from 'vitest';
// @ts-expect-error untyped module
import rule from '../../../src/rules/no-define-integration-call';

const errors = [{ messageId: 'noDefineIntegrationCall', type: 'CallExpression' }];

describe('no-define-integration-call', () => {
  test('ruleTester', () => {
    const ruleTester = new RuleTester({
      parserOptions: {
        ecmaVersion: 2020,
        sourceType: 'module',
      },
    });

    ruleTester.run('no-define-integration-call', rule, {
      valid: [
        {
          code: `
            const _fooIntegration = options => ({ name: 'Foo', setup() {} });
            export const fooIntegration = _fooIntegration;
          `,
        },
        {
          code: 'export function defineIntegration(fn) { return fn; }',
        },
      ],
      invalid: [
        {
          code: "export const fooIntegration = defineIntegration(() => ({ name: 'Foo', setup() {} }));",
          errors,
        },
        {
          code: "export const fooIntegration = core.defineIntegration(() => ({ name: 'Foo', setup() {} }));",
          errors,
        },
        // Calls inside a factory are reported too, so there is one simple rule.
        {
          code: `
            export function makeFooIntegration(name) {
              return defineIntegration(() => ({ name, setup() {} }));
            }
          `,
          errors,
        },
      ],
    });
  });
});
