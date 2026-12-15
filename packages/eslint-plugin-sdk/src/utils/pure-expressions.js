'use strict';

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

function unwrap(node) {
  let current = node;
  while (current && TS_WRAPPERS.has(current.type)) {
    current = current.expression;
  }
  return current;
}

// Rolldown folds literal arithmetic and string concatenation before consumers see them.
function isConstantExpression(expression) {
  const node = unwrap(expression);
  return (
    node.type === 'Literal' ||
    (node.type === 'BinaryExpression' &&
      ['+', '-', '*', '/', '%', '**'].includes(node.operator) &&
      isConstantExpression(node.left) &&
      isConstantExpression(node.right))
  );
}

function isPureBuiltin(node, checkExpression) {
  const callee = unwrap(node.callee);
  if (node.type === 'NewExpression') {
    if (callee.type !== 'Identifier') {
      return false;
    }
    if (callee.name === 'RegExp') {
      return node.arguments.every(isConstantExpression);
    }
    return (
      PURE_COLLECTIONS.has(callee.name) &&
      node.arguments.every(arg => {
        const value = unwrap(arg);
        return value.type === 'ArrayExpression' && value.elements.every(el => el && checkExpression(el, false));
      })
    );
  }

  const isSymbol =
    (callee.type === 'Identifier' && callee.name === 'Symbol') ||
    (callee.type === 'MemberExpression' &&
      !callee.computed &&
      callee.object.type === 'Identifier' &&
      callee.object.name === 'Symbol' &&
      callee.property.name === 'for');
  return (
    isSymbol && node.arguments.every(arg => unwrap(arg).type === 'Literal' || unwrap(arg).type === 'TemplateLiteral')
  );
}

module.exports = { unwrap, isConstantExpression, isPureBuiltin };
