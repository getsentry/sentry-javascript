'use strict';

/**
 * @fileoverview Rule to forbid `defineIntegration(...)` calls in SDK source.
 *
 * A bundler keeps a module-level call when it cannot see what the call returns, for example when the callee is in
 * another module. Turbopack then kept every integration defined with `defineIntegration`, and all the code it uses, in
 * bundles that never use the integration (#27053). Annotate the integration with the `DefinedIntegration` type instead.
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
        'Do not call `defineIntegration` in SDK source: bundlers can keep the integration even when it is unused. Write `export const fooIntegration: DefinedIntegration<typeof _fooIntegration> = _fooIntegration;` instead.',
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
