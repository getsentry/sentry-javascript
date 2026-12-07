'use strict';

/**
 * @fileoverview Rule to forbid `defineIntegration(...)` calls in SDK code.
 *
 * Turbopack cannot remove an unused `export const fooIntegration = defineIntegration(...)` when `@sentry/core` is in
 * another module. It keeps the integration and all the code that the integration uses (#27053).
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
        'Do not call `defineIntegration()` in SDK code. Turbopack cannot remove the call, so the integration stays in the bundle of apps that do not use it. Write `export const fooIntegration: DefinedIntegration<typeof _fooIntegration> = _fooIntegration;` instead.',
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
