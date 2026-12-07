import { RuleTester } from 'eslint';
import { describe, test } from 'vitest';
// @ts-expect-error untyped module
import rule from '../../../src/rules/require-integration-options';

const errors = [{ messageId: 'requireIntegrationOptions', type: 'ObjectExpression' }];

describe('require-integration-options', () => {
  test('ruleTester', () => {
    const ruleTester = new RuleTester({
      parserOptions: {
        ecmaVersion: 2020,
        sourceType: 'module',
      },
    });

    ruleTester.run('require-integration-options', rule, {
      valid: [
        {
          code: "const _fooIntegration = (options = {}) => ({ name: 'Foo', _options: options, setup() {} });",
        },
        {
          code: `
            const _fooIntegration = options => {
              const integration = baseIntegration({ ...options, instrumentNavigation: false });
              return { ...integration, _options: options, afterAllSetup() {} };
            };
          `,
        },
        // Takes no options.
        {
          code: "const _fooIntegration = () => ({ name: 'Foo', setupOnce() {} });",
        },
        // A `{ name }` object without integration hooks is no integration.
        {
          code: "const toSpan = options => ({ name: options.name, op: 'http' });",
        },
        // Bundler plugins have the same shape.
        {
          code: "export const sentryPlugin = options => ({ name: 'sentry', setup(build) {} });",
          filename: '/repo/packages/bundler-plugins/src/esbuild/index.ts',
        },
      ],
      invalid: [
        {
          code: "const _fooIntegration = (options = {}) => ({ name: 'Foo', setup() {} });",
          errors,
        },
        // A wrapper must record the user's options, not the ones it passes to the integration it wraps.
        {
          code: `
            const _fooIntegration = options => {
              const integration = baseIntegration({ ...options, instrumentNavigation: false });
              return { ...integration, afterAllSetup() {} };
            };
          `,
          errors,
        },
        {
          code: "const _fooIntegration = ({ client }) => ({ name: 'Foo', setupOnce() {} });",
          errors,
        },
        // A shim ignores its options, but the report still shows what the user passed.
        {
          code: "const _fooIntegrationShim = _options => ({ name: 'Foo', setupOnce() {} });",
          errors,
        },
      ],
    });
  });
});
