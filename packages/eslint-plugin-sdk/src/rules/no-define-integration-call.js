'use strict';

/**
 * @fileoverview Rule to forbid `defineIntegration(...)` calls in SDK code.
 *
 * `defineIntegration` only returns the function it gets. But a bundler must prove that before it can remove an unused
 * `export const fooIntegration = defineIntegration(...)`. Turbopack cannot do that when `@sentry/core` is in another
 * module. It then keeps the integration and all the code the integration uses in the bundle of each app that reaches
 * the file, even when the app never uses the integration. That put the tracing code into apps that exclude tracing
 * (#27053).
 *
 * A plain function needs no proof, so every bundler can remove it. The `DefinedIntegration` type gives it the same
 * public type that `defineIntegration` returns:
 *
 *   // Wrong
 *   export const fooIntegration = defineIntegration(_fooIntegration);
 *
 *   // Right
 *   export const fooIntegration: DefinedIntegration<typeof _fooIntegration> = _fooIntegration;
 *
 * `defineIntegration` stays in the public API for users.
 */

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Forbid `defineIntegration(...)` calls in SDK source',
      category: 'Possible Errors',
      recommended: true,
    },
    fixable: null,
    schema: [],
    messages: {
      noDefineIntegrationCall:
        'Do not call `defineIntegration()` in SDK code. Some bundlers, such as Turbopack, cannot remove this call, so the integration and all the code it uses stay in the bundle of apps that never use it. Use a plain function with the `DefinedIntegration` type instead: `export const fooIntegration: DefinedIntegration<typeof _fooIntegration> = _fooIntegration;`. Details: packages/eslint-plugin-sdk/src/rules/no-define-integration-call.js',
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        const callee = node.callee;
        const isDefineIntegration =
          (callee.type === 'Identifier' && callee.name === 'defineIntegration') ||
          (callee.type === 'MemberExpression' && !callee.computed && callee.property.name === 'defineIntegration');

        if (isDefineIntegration) {
          context.report({ node, messageId: 'noDefineIntegrationCall' });
        }
      },
    };
  },
};
