'use strict';

/**
 * @fileoverview Rule to disallow `_INTERNAL_`-prefixed exports in packages that are internal as a whole.
 *
 * The prefix tells users of a public package that an export is not for them. The README of an
 * internal package already says that about everything in it, so the prefix there is only noise.
 *
 * Importing a prefixed export from another package, such as `@sentry/core`, is fine.
 */

const { splitPackagePath } = require('../utils/browser-facing');

const INTERNAL_PREFIX = '_INTERNAL_';

/**
 * The SDK packages whose README says that they are internal. `core` is left out on purpose: it also
 * holds the API that the public SDKs re-export, so the prefix still separates the two there.
 */
const INTERNAL_PACKAGES = new Set([
  'browser-utils',
  'feedback',
  'integration-shims',
  'replay-canvas',
  'replay-internal',
  'replay-worker',
  'server-runtime-injection',
  'server-utils',
]);

function isInternalPackageSource(filename) {
  const location = splitPackagePath(filename);

  return !!location && INTERNAL_PACKAGES.has(location.pkg) && location.path.startsWith('src/');
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow `_INTERNAL_`-prefixed exports in internal packages',
      category: 'Best Practices',
      recommended: true,
    },
    fixable: null,
    schema: [],
    messages: {
      internalPrefixExport:
        'Do not export `{{name}}` with the `_INTERNAL_` prefix. This whole package is internal, so export it without the prefix.',
    },
  },
  create: function (context) {
    if (!isInternalPackageSource(context.getFilename())) {
      return {};
    }

    function check(node) {
      // `export { foo as 'bar' }` has a string literal here instead of an identifier.
      const name = node.name ?? node.value;
      if (name?.startsWith(INTERNAL_PREFIX)) {
        context.report({ node, messageId: 'internalPrefixExport', data: { name } });
      }
    }

    return {
      ExportNamedDeclaration(node) {
        const { declaration, specifiers } = node;

        if (declaration?.type === 'VariableDeclaration') {
          declaration.declarations.forEach(({ id }) => check(id));
        } else if (declaration) {
          check(declaration.id);
        }

        specifiers.forEach(({ exported }) => check(exported));
      },
      'ExportAllDeclaration[exported]'(node) {
        check(node.exported);
      },
    };
  },
};
