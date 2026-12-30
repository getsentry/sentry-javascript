'use strict';

/**
 * The SDK keeps the transaction name of a request or page on the isolation scope. The current scope wins when both are
 * merged into an event, so a name that is left there hides every name that is set on the isolation scope later.
 *
 * Both kinds of scope have the same type, so this rule goes by name: `setTransactionName()` must be called on
 * `getIsolationScope()` or on a variable that is called `isolationScope` (or ends in `IsolationScope`). Reading
 * `getScopeData().transactionName` off any other scope is reported too, because the name is not there.
 *
 * To name a single event inside `withScope()`, disable the rule on that line and say why.
 */

const ISOLATION_SCOPE_NAME = /(^i|I)solationScope$/;

function unwrap(node) {
  let current = node;
  while (
    current.type === 'ChainExpression' ||
    current.type === 'TSNonNullExpression' ||
    current.type === 'TSAsExpression'
  ) {
    current = current.expression;
  }
  return current;
}

function getMethodCall(node, methodName) {
  const call = unwrap(node);
  if (
    call.type === 'CallExpression' &&
    call.callee.type === 'MemberExpression' &&
    call.callee.property.type === 'Identifier' &&
    call.callee.property.name === methodName
  ) {
    return call;
  }
  return undefined;
}

function isIsolationScope(node) {
  let target = unwrap(node);
  if (target.type === 'CallExpression') {
    target = target.callee;
  }
  if (target.type === 'MemberExpression') {
    target = target.property;
  }
  return target.type === 'Identifier' && ISOLATION_SCOPE_NAME.test(target.name);
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Require the transaction name to be set on and read from the isolation scope.',
    },
    schema: [],
    messages: {
      set: 'Set the transaction name on `getIsolationScope()`. On the current scope, it hides every name that is set on the isolation scope later. If this is an isolation scope, call the variable `isolationScope`.',
      get: 'The SDK sets the transaction name on the isolation scope. Read it from `getCombinedScopeData(getIsolationScope(), getCurrentScope())`.',
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        const call = getMethodCall(node, 'setTransactionName');
        if (call && !isIsolationScope(call.callee.object)) {
          context.report({ node, messageId: 'set' });
        }
      },
      MemberExpression(node) {
        if (node.property.type !== 'Identifier' || node.property.name !== 'transactionName') {
          return;
        }
        const call = getMethodCall(node.object, 'getScopeData');
        if (call && !isIsolationScope(call.callee.object)) {
          context.report({ node, messageId: 'get' });
        }
      },
    };
  },
};
