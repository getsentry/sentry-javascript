'use strict';

/**
 * @fileoverview Rule to require that integrations record the options they were created with.
 *
 * SDK configuration reporting reads the options from `_options` on the integration instance. An integration that takes
 * options must set it on the object it returns, or the report only shows its name.
 *
 * Oxlint offers no type information to JS plugins, so the rule looks for the shape of an integration instead: an object
 * literal with at least one integration hook and a `name` or a spread of another integration. When the function that
 * returns it takes a parameter, the object must have an `_options` property.
 *
 * The rule cannot see an integration that has another shape, so these need a test instead:
 * - a wrapper that returns another integration's instance: set `integration._options = options` before the return,
 *   or the report shows the options that the wrapper passed on, not the ones the user passed
 * - an object without hooks, such as a shim
 * - a class instance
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
        'Integrations that take options must record them on `_options`, so SDK configuration reporting can read them.',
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
