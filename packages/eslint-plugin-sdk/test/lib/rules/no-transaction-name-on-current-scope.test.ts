import { RuleTester } from 'eslint';
import { describe, test } from 'vitest';
// @ts-expect-error untyped module
import rule from '../../../src/rules/no-transaction-name-on-current-scope';

describe('no-transaction-name-on-current-scope', () => {
  test('ruleTester', () => {
    const ruleTester = new RuleTester({
      parserOptions: {
        ecmaVersion: 2020,
      },
    });

    ruleTester.run('no-transaction-name-on-current-scope', rule, {
      valid: [
        { code: "getIsolationScope().setTransactionName('GET /');" },
        { code: "Sentry.getIsolationScope().setTransactionName('GET /');" },
        { code: "withIsolationScope(isolationScope => isolationScope.setTransactionName('GET /'));" },
        { code: "requestIsolationScope?.setTransactionName('GET /');" },
        { code: 'getIsolationScope().getScopeData().transactionName;' },
        { code: 'getCombinedScopeData(getIsolationScope(), getCurrentScope()).transactionName;' },
        { code: 'getCurrentScope().getScopeData().tags;' },
      ],
      invalid: [
        { code: "getCurrentScope().setTransactionName('GET /');", errors: [{ messageId: 'set' }] },
        { code: "Sentry.getCurrentScope().setTransactionName('GET /');", errors: [{ messageId: 'set' }] },
        { code: "withScope(scope => { scope.setTransactionName('GET /'); });", errors: [{ messageId: 'set' }] },
        { code: "currentScope?.setTransactionName('GET /');", errors: [{ messageId: 'set' }] },
        { code: 'getCurrentScope().getScopeData().transactionName;', errors: [{ messageId: 'get' }] },
        { code: 'scope?.getScopeData()?.transactionName;', errors: [{ messageId: 'get' }] },
      ],
    });
  });
});
