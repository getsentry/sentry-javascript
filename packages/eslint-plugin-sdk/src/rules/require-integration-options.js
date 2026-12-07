'use strict';

/**
 * @fileoverview Rule to require that integrations record the options they were created with.
 *
 * SDK configuration reporting reads the options from `_options` on the integration instance.
 *
 * The rule only sees an object literal that has an integration hook. A wrapper that returns the instance of another
 * integration, a shim without hooks, and a class instance need a test instead.
 */

const { splitPackagePath } = require('../utils/browser-facing');

const INTEGRATION_HOOKS = new Set([
  'setupOnce',
  'beforeSetup',
  'setup',
  'afterAllSetup',
  'preprocessEvent',
  'processEvent',
  'processSpan',
  'processSegmentSpan',
]);

/**
 * Bundler and framework plugins are also `{ name, setup }` objects, so the files that define them are skipped. Paths
 * are relative to `packages/`.
 */
const PLUGIN_PATHS = [
  /^bundler-plugins\//,
  /^server-runtime-injection\//,
  /^bun\/src\/plugin\.ts$/,
  /^nitro\/src\/(?:module|orchestrion)\.ts$/,
  /^node\/src\/bundler-plugin\//,
  /^nuxt\/src\/runtime\/plugins\//,
  /^server-utils\/src\/nitro\/module\.ts$/,
  /^server-utils\/src\/orchestrion\/bundler\//,
  /^tanstackstart-react\/src\/vite\//,
];

const FUNCTIONS = new Set(['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration']);

function isPluginFile(filename) {
  const location = splitPackagePath(filename);

  return !!location && PLUGIN_PATHS.some(pattern => pattern.test(`${location.pkg}/${location.path}`));
}

function getPropertyName(property) {
  if (property.type !== 'Property' || property.computed) {
    return undefined;
  }

  return property.key.type === 'Identifier' ? property.key.name : property.key.value;
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Require integrations that take options to record them on `_options`',
      category: 'Possible Errors',
      recommended: true,
    },
    fixable: null,
    schema: [],
    messages: {
      requireIntegrationOptions:
        'This integration takes options but does not record them. Add `_options: options` to the object, so the SDK config report shows what the user passed.',
    },
  },
  create(context) {
    if (isPluginFile(context.getFilename())) {
      return {};
    }

    return {
      ObjectExpression(node) {
        const names = node.properties.map(getPropertyName);
        const isIntegration =
          names.some(name => INTEGRATION_HOOKS.has(name)) &&
          (names.includes('name') || node.properties.some(property => property.type === 'SpreadElement'));
        if (!isIntegration || names.includes('_options')) {
          return;
        }

        let fn = node.parent;
        while (fn && !FUNCTIONS.has(fn.type)) {
          fn = fn.parent;
        }

        if (fn?.params.length) {
          context.report({ node, messageId: 'requireIntegrationOptions' });
        }
      },
    };
  },
};
