'use strict';

/**
 * Flags `expect(spy.mock.calls[0]?.[0])` and `expect(spy.mock.lastCall)`.
 * The spy matchers (`toHaveBeenCalledWith`, `toHaveBeenNthCalledWith`,
 * `toHaveBeenLastCalledWith`) check the same thing and print every call
 * when they fail.
 *
 * Call counts are left to `vitest/prefer-to-have-length` and
 * `vitest/prefer-to-have-been-called-times`.
 *
 * Aggregates such as `spy.mock.calls.flat()` or `.filter(...)` have no
 * matcher, so they are allowed.
 */

function unwrap(node) {
  let current = node;
  while (
    current &&
    (current.type === 'ChainExpression' ||
      current.type === 'TSNonNullExpression' ||
      current.type === 'TSAsExpression' ||
      current.type === 'TSSatisfiesExpression' ||
      current.type === 'ParenthesizedExpression')
  ) {
    current = current.expression;
  }
  return current;
}

function propertyName(member) {
  if (!member.computed && member.property.type === 'Identifier') {
    return member.property.name;
  }
  return undefined;
}

/** Whether `node` is `<anything>.mock.<name>`. */
function isMockProperty(node, names) {
  return (
    node.type === 'MemberExpression' &&
    names.includes(propertyName(node)) &&
    unwrap(node.object).type === 'MemberExpression' &&
    propertyName(unwrap(node.object)) === 'mock'
  );
}

/**
 * Walks down the member chain of an `expect()` argument and returns the
 * name of the construct it reads, or undefined.
 */
function findMockRead(arg) {
  let parent;
  let node = unwrap(arg);
  while (node && node.type === 'MemberExpression') {
    if (isMockProperty(node, ['lastCall'])) {
      return 'lastCall';
    }
    if (isMockProperty(node, ['calls']) && parent) {
      return parent.computed ? 'calls[n]' : undefined;
    }
    parent = node;
    node = unwrap(node.object);
  }
  return undefined;
}

module.exports = {
  meta: {
    type: 'suggestion',
    docs: {
      description: 'Use spy matchers instead of reading `spy.mock.calls` inside `expect()`.',
    },
    schema: [],
    messages: {
      callArgs:
        'Do not assert on `spy.mock.{{read}}`. Use `toHaveBeenCalledWith`, `toHaveBeenNthCalledWith` or `toHaveBeenLastCalledWith`, with asymmetric matchers such as `expect.objectContaining` for parts of an argument.',
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        if (node.callee.type !== 'Identifier' || node.callee.name !== 'expect' || node.arguments.length === 0) {
          return;
        }
        const read = findMockRead(node.arguments[0]);
        if (read) {
          context.report({ node: node.arguments[0], messageId: 'callArgs', data: { read } });
        }
      },
    };
  },
};
