'use strict';

/**
 * @fileoverview Rule to require module-scope code that bundlers can drop when it is unused.
 *
 * The flat ESM builds put a whole package into a few files. A bundler can then drop unused code only
 * statement by statement, and only when it can tell that evaluating the statement has no side
 * effects. esbuild and bun do not look into the functions that are called, and do not honor
 * `__NO_SIDE_EFFECTS__` across files, so a module-scope call such as `defineIntegration(...)` keeps
 * the integration, and everything it reaches, in every bundle.
 *
 * The rule reports module-scope expressions that esbuild keeps. A call or `new` that is free of side
 * effects needs a `/* @__PURE__ *\/` annotation. The rule offers it as a suggestion, not a fix: a
 * wrong annotation lets bundlers drop a call that must run, so a person has to decide. Apply it in
 * an editor, or with `oxlint --fix-suggestions`. Other expressions (spreads,
 * property reads, template literals with values) need to be written as literals, or wrapped in an
 * annotated function call.
 */

const { splitPackagePath } = require('../utils/browser-facing');
const { KNOWN_GLOBALS } = require('../utils/known-globals');

/**
 * Packages that publish a flat ESM build and call pure helpers of other packages. `core` is left out:
 * its own build sees the `__NO_SIDE_EFFECTS__` annotations on its helpers and marks the calls.
 */
const IN_SCOPE_PACKAGES = new Set(['node', 'opentelemetry', 'server-runtime-injection', 'server-utils']);

/** Files that are meant to run when they load: worker scripts and loader hooks. */
const ENTRY_SCRIPTS = [
  /^node\/src\/integrations\/anr\/worker\.ts$/,
  /^node\/src\/integrations\/local-variables\/worker\.ts$/,
  /^server-runtime-injection\/src\/import-hook\.mjs$/,
];

const TS_WRAPPERS = new Set([
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSNonNullExpression',
  'TSTypeAssertion',
  'TSInstantiationExpression',
  'ParenthesizedExpression',
]);

/** Constructors that esbuild treats as free of side effects when they get no or literal arguments. */
const PURE_COLLECTIONS = new Set(['Map', 'Set', 'WeakMap', 'WeakSet']);

const PURE_COMMENT = /^\s*[@#]__PURE__\s*$/;

function isInScope(filename) {
  const location = splitPackagePath(filename);
  return (
    !!location &&
    IN_SCOPE_PACKAGES.has(location.pkg) &&
    location.path.startsWith('src/') &&
    !ENTRY_SCRIPTS.some(pattern => pattern.test(`${location.pkg}/${location.path}`))
  );
}

function unwrap(node) {
  let current = node;
  while (current && TS_WRAPPERS.has(current.type)) {
    current = current.expression;
  }
  return current;
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Require module-scope code that bundlers can drop when it is unused.',
      recommended: true,
    },
    messages: {
      annotate:
        'Bundlers cannot drop this module-scope {{kind}} when it is unused. Add `/* @__PURE__ */` if it has no side effects (`oxlint --fix-suggestions` adds it).',
      addPure: 'Add `/* @__PURE__ */`. Only do this if the {{kind}} has no side effects.',
      impure:
        'Bundlers cannot drop this module-scope {{kind}} when it is unused. Write it as a literal, or move it into an annotated function call.',
      statement:
        'Module-scope statements run when the module loads, so bundlers always keep them. Move it into a function.',
      staticField:
        'The build turns a static class field into an assignment after the class, which bundlers always keep. Set it in a function, or make it a static getter.',
    },
    hasSuggestions: true,
    schema: [],
  },

  create(context) {
    if (!isInScope(context.filename)) {
      return {};
    }

    const sourceCode = context.sourceCode;

    function hasPureComment(node) {
      return sourceCode.getCommentsBefore(node).some(comment => PURE_COMMENT.test(comment.value));
    }

    function report(node, kind) {
      if (node.type === 'CallExpression' || node.type === 'NewExpression') {
        context.report({
          node,
          messageId: 'annotate',
          data: { kind },
          suggest: [
            {
              messageId: 'addPure',
              data: { kind },
              fix: fixer => fixer.insertTextBefore(node, '/* @__PURE__ */ '),
            },
          ],
        });
      } else {
        context.report({ node, messageId: 'impure', data: { kind } });
      }
    }

    function isPureCollection(node) {
      const callee = unwrap(node.callee);
      return (
        node.type === 'NewExpression' &&
        callee.type === 'Identifier' &&
        PURE_COLLECTIONS.has(callee.name) &&
        node.arguments.every(arg => {
          const value = unwrap(arg);
          return value.type === 'ArrayExpression' && value.elements.every(el => el && checkExpression(el, false));
        })
      );
    }

    function isPureSymbol(node) {
      const callee = unwrap(node.callee);
      const isSymbol =
        (callee.type === 'Identifier' && callee.name === 'Symbol') ||
        (callee.type === 'MemberExpression' &&
          !callee.computed &&
          callee.object.type === 'Identifier' &&
          callee.object.name === 'Symbol' &&
          callee.property.name === 'for');
      return (
        node.type === 'CallExpression' &&
        isSymbol &&
        node.arguments.every(arg => unwrap(arg).type === 'Literal' || unwrap(arg).type === 'TemplateLiteral')
      );
    }

    /**
     * Returns whether `node` is free of side effects for esbuild. Reports the outermost part that is
     * not, when `shouldReport` is set.
     */
    function checkExpression(expression, shouldReport = true) {
      const node = unwrap(expression);
      if (!node) {
        return true;
      }

      const fail = (kind, target = node) => {
        if (shouldReport) {
          report(target, kind);
        }
        return false;
      };

      switch (node.type) {
        case 'Identifier':
          return moduleNames.has(node.name) || KNOWN_GLOBALS.has(node.name) || fail('global read');

        case 'Literal':
        case 'ThisExpression':
        case 'ArrowFunctionExpression':
        case 'FunctionExpression':
          return true;

        case 'TemplateLiteral':
          return node.expressions.length === 0 || fail('template literal');

        case 'UnaryExpression':
          return checkUnary(node, fail, shouldReport);

        case 'LogicalExpression':
        case 'ConditionalExpression':
          return ['test', 'left', 'right', 'consequent', 'alternate']
            .filter(key => node[key])
            .every(key => checkExpression(node[key], shouldReport));

        case 'BinaryExpression':
          if (['===', '!=='].includes(node.operator)) {
            return checkExpression(node.left, shouldReport) && checkExpression(node.right, shouldReport);
          }
          return (unwrap(node.left).type === 'Literal' && unwrap(node.right).type === 'Literal') || fail('operation');

        case 'ArrayExpression':
          return node.elements.every(el => {
            if (el && el.type === 'SpreadElement') {
              return fail('spread');
            }
            return !el || checkExpression(el, shouldReport);
          });

        case 'ObjectExpression':
          return node.properties.every(prop => {
            if (prop.type === 'SpreadElement') {
              return fail('spread');
            }
            if (prop.computed && !checkKey(prop.key)) {
              return fail('computed key');
            }
            return checkExpression(prop.value, shouldReport);
          });

        case 'ClassExpression':
          return checkClass(node, shouldReport);

        case 'CallExpression':
        case 'NewExpression':
          if (hasPureComment(node) || isPureCollection(node) || isPureSymbol(node)) {
            return node.arguments.every(arg =>
              // Report the spread, not the call: the call already has its annotation.
              arg.type === 'SpreadElement' ? fail('spread', arg) : checkExpression(arg, shouldReport),
            );
          }
          return fail(node.type === 'CallExpression' ? 'call' : '`new` expression');

        case 'MemberExpression':
        case 'ChainExpression':
          return fail('property read');

        default:
          return fail('expression');
      }
    }

    function checkUnary(node, fail, shouldReport) {
      const argument = unwrap(node.argument);
      if (node.operator === 'delete') {
        return fail('`delete`');
      }
      if (node.operator === 'typeof' && argument.type === 'Identifier') {
        return true;
      }
      // `-`, `+` and `~` convert their operand, which can call its `valueOf()`.
      if (['-', '+', '~'].includes(node.operator) && argument.type !== 'Literal') {
        return fail('operation');
      }
      return checkExpression(node.argument, shouldReport);
    }

    function checkKey(key) {
      const value = unwrap(key);
      return value.type === 'Literal' || (value.type === 'TemplateLiteral' && value.expressions.length === 0);
    }

    function checkClass(node, shouldReport = true) {
      let pure = true;
      if (node.superClass && unwrap(node.superClass).type !== 'Identifier') {
        pure = checkExpression(node.superClass, shouldReport) && pure;
      }
      for (const member of node.body.body) {
        if (member.type === 'StaticBlock') {
          if (shouldReport) {
            context.report({ node: member, messageId: 'statement' });
          }
          pure = false;
        } else if (
          member.static &&
          member.value &&
          (member.type === 'PropertyDefinition' || member.type === 'ClassProperty')
        ) {
          if (shouldReport) {
            context.report({ node: member, messageId: 'staticField' });
          }
          pure = false;
        }
        // The build moves instance fields into the constructor, so only the keys of methods, accessors
        // and static members are evaluated with the class.
        const isInstanceField =
          !member.static && (member.type === 'PropertyDefinition' || member.type === 'ClassProperty');
        if (member.computed && !isInstanceField && !checkKey(member.key)) {
          if (shouldReport) {
            context.report({ node: member.key, messageId: 'impure', data: { kind: 'computed key' } });
          }
          pure = false;
        }
      }
      return pure;
    }

    function checkStatement(statement) {
      switch (statement.type) {
        case 'ImportDeclaration':
        case 'ExportAllDeclaration':
        case 'FunctionDeclaration':
        case 'TSDeclareFunction':
        case 'TSTypeAliasDeclaration':
        case 'TSInterfaceDeclaration':
        case 'TSModuleDeclaration':
        case 'TSImportEqualsDeclaration':
        case 'TSExportAssignment':
        case 'EmptyStatement':
          return;
        case 'TSEnumDeclaration':
          // A non-const enum compiles to an IIFE that bundlers keep.
          if (!statement.const) {
            context.report({ node: statement, messageId: 'statement' });
          }
          return;
        case 'ExportNamedDeclaration':
          if (statement.declaration) {
            checkStatement(statement.declaration);
          }
          return;
        case 'ExportDefaultDeclaration':
          if (statement.declaration.type === 'ClassDeclaration') {
            checkClass(statement.declaration);
          } else if (!statement.declaration.type.endsWith('Declaration')) {
            checkExpression(statement.declaration);
          }
          return;
        case 'VariableDeclaration':
          for (const declarator of statement.declarations) {
            if (declarator.id.type !== 'Identifier') {
              context.report({ node: declarator, messageId: 'impure', data: { kind: 'destructuring' } });
            } else {
              checkExpression(declarator.init);
            }
          }
          return;
        case 'ClassDeclaration':
          checkClass(statement);
          return;
        case 'ExpressionStatement':
          if (statement.directive) {
            return;
          }
        // falls through
        default:
          context.report({ node: statement, messageId: 'statement' });
      }
    }

    /** Names that the module imports or declares at module scope. */
    const moduleNames = new Set();

    function collectNames(statement) {
      const declaration = statement.type.startsWith('Export') ? statement.declaration : statement;
      if (!declaration) {
        return;
      }
      if (declaration.type === 'ImportDeclaration') {
        declaration.specifiers.forEach(specifier => moduleNames.add(specifier.local.name));
      } else if (declaration.type === 'VariableDeclaration') {
        declaration.declarations.forEach(d => d.id.type === 'Identifier' && moduleNames.add(d.id.name));
      } else if (declaration.id && declaration.id.type === 'Identifier') {
        moduleNames.add(declaration.id.name);
      }
    }

    return {
      Program(program) {
        program.body.forEach(collectNames);
        program.body.forEach(checkStatement);
      },
    };
  },
};
